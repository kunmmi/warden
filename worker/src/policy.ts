/**
 * Deterministic policy layer — and on Solana it IS THE WALL.
 *
 * On the EVM chain this project was forked from, the per-trade, daily, ops and
 * drawdown caps were also enforced on-chain by the account contract, so this
 * file was a cheap mirror that explained rejections before gas was spent. A
 * plain Solana keypair has no such backstop: nothing re-checks an amount after
 * this function says ok. So the posture is deliberately conservative — a rule
 * here that is too loose is a hole, not a missed optimisation. See
 * packages/core/src/wall.ts for the honest statement of what that means.
 *
 * Nothing in this file may call an LLM, read agent memory, or take a string that
 * originated from a model. Intents come in typed; verdicts go out typed.
 *
 * Addresses are base58 and CASE-SENSITIVE: every comparison here is exact.
 */

import { isSolanaAddress } from "../../packages/core/src/index";
import { scoutAllows, type ScoutLimits } from "./quarantine";

export interface AgentLimits {
  /** USDG (6dp) ceiling for a single trade. */
  perTradeUsdg: bigint;
  /** USDG (6dp) ceiling summed over a rolling 24h window. */
  dailyUsdg: bigint;
  /** Program ids the agent may invoke (the Jupiter aggregator, the SPL token program for transfers). */
  allowedTargets: readonly string[];
  /** Token mints the agent may hold or trade. */
  allowedAssets: readonly string[];
  /**
   * Addresses USDC may be sent to. An EMPTY array means the agent has no
   * transfer permission at all; UNDEFINED is treated the same way — unlike the
   * EVM wall there is no legacy "free-form transfer" grant to stay compatible
   * with, so the safe reading is the only reading.
   */
  withdrawalAddresses?: readonly string[];
  /** Drawdown (bps from high-water mark) at which the breaker pauses the agent. */
  maxDrawdownBps: number;
  /** Unix seconds after which the grant is dead regardless of anything. */
  expiresAt: number;
  /** Ops ceiling per rolling 24h. */
  maxOpsPerDay: number;
}

export type TradeIntent = {
  /**
   * Opaque link to the `decisions` row that produced this intent — set upstream
   * (strategist / chat / tick fallback), stamped onto the trade for attribution.
   * checkPolicy MUST ignore it: this stays a numbers-only decision.
   */
  decisionId?: string;
} & ({
  kind: "swap";
  /** The program that executes it (Jupiter). */
  target: string;
  sellToken: string;
  buyToken: string;
  /** Raw units of sellToken (USDC = 6dp, SOL = 9dp, …) — what executes. */
  sellAmountRaw: bigint;
  /** USDG-equivalent size (6dp) — what the caps judge. */
  notionalUsdg: bigint;
} | {
  /**
   * USDC leaving the wallet to an external recipient (chat /transfer, confirmed).
   * `target` is the USDC mint; the recipient must be on the withdrawal allowlist.
   */
  kind: "transfer";
  target: string;
  recipient: string;
  amountUsdg: bigint;
});

export type Verdict =
  | { ok: true }
  | { ok: false; rule: string; detail: string };

export interface AgentState {
  spentTodayUsdg: bigint;
  /** Executed operations in the trailing 24h. */
  opsToday: number;
  highWaterMarkUsdg: bigint;
  equityUsdg: bigint;
  /**
   * Is `equityUsdg` the WHOLE book? False when a held asset couldn't be valued
   * this tick, in which case the figure is a partial sum — lower than reality,
   * not equal to it.
   *
   * The drawdown rule must not run on a partial total. Doing so reads the
   * missing asset as a loss and rejects every intent, INCLUDING the sell that
   * would clear the position — the agent locks itself in precisely when the
   * owner most needs it to act. Absent = true.
   */
  equityKnown?: boolean;
  nowSec: number;
}

/**
 * Everything the scout ceiling needs, supplied BY THE CALLER, never by the intent.
 *
 * Intents come from strategies, including user-written ones, so a flag carried on
 * the intent saying "this token is priceable" would be a flag a strategy could
 * simply set. Only the tick knows what it managed to price, so only the tick
 * gets to say. NEVER leave this absent on a live path: an unpriceable buy would
 * then be limited only by the per-trade cap.
 */
export interface ScoutContext {
  limits: ScoutLimits;
  /** Did the tick fail to price the token being BOUGHT this cycle? */
  buyUnpriceable: boolean;
  /** USDG (6dp) already sunk into that same token. */
  existingCostUsdg: bigint;
  /** USDG (6dp) total across every unpriceable position held. */
  quarantinedUsdg: bigint;
}

/**
 * Whether the token being BOUGHT can be sold back into cash right now, from a
 * live Jupiter quote taken by the caller. Absent = unchecked (backtests,
 * fixtures). NEVER leave it absent on a live path.
 */
export interface ExitContext {
  buyHasExitRoute: boolean;
}

export function checkPolicy(
  intent: TradeIntent,
  limits: AgentLimits,
  state: AgentState,
  scout?: ScoutContext,
  exit?: ExitContext,
): Verdict {
  if (state.nowSec >= limits.expiresAt) {
    return { ok: false, rule: "expiry", detail: "grant expired" };
  }

  if (!limits.allowedTargets.includes(intent.target)) {
    return { ok: false, rule: "target-allowlist", detail: `target ${intent.target} not allowed` };
  }

  if (intent.kind === "swap") {
    if (intent.sellToken === intent.buyToken) {
      return { ok: false, rule: "same-asset", detail: "sell and buy token are the same" };
    }
    if (intent.sellAmountRaw <= 0n || intent.notionalUsdg <= 0n) {
      return { ok: false, rule: "swap-amount", detail: "swap amount must be positive" };
    }
    for (const token of [intent.sellToken, intent.buyToken]) {
      if (!limits.allowedAssets.includes(token)) {
        return { ok: false, rule: "asset-allowlist", detail: `asset ${token} not allowed` };
      }
    }

    // NEVER ENTER A POSITION YOU CANNOT EXIT.
    //
    // A token can buy fine and have no route back — a freshly rugged pool, a
    // mint with a frozen authority, liquidity pulled between the two quotes. No
    // cap or breaker helps once money is stuck in it. The refusal has to come
    // BEFORE the buy, because that is the only moment it is still free.
    //
    // Sells are never blocked by this rule: it only ever inspects buyToken, so
    // getting OUT of anything stays attemptable.
    if (exit && !exit.buyHasExitRoute) {
      return {
        ok: false,
        rule: "no-exit",
        detail: `refusing to buy ${intent.buyToken}: there is no sell route back to cash right now, so the position could be opened and never closed.`,
      };
    }

    // BUYING SOMETHING NOBODY CAN PRICE.
    //
    // A token the tick couldn't value is one whose worth is genuinely unknown:
    // its pool is too thin to trust. The drawdown breaker cannot protect that
    // money, because protecting it would mean believing the price it just
    // refused. So the scout BUDGET is the only control there is, and it has to
    // bite here — before the position exists.
    if (scout?.buyUnpriceable) {
      const verdict = scoutAllows(
        {
          spendUsdg: intent.notionalUsdg,
          existingCostUsdg: scout.existingCostUsdg,
          quarantinedUsdg: scout.quarantinedUsdg,
        },
        scout.limits,
      );
      if (!verdict.ok) return { ok: false, rule: "scout-budget", detail: verdict.reason };
    }
  }

  if (intent.kind === "transfer") {
    // Must at least be a plausible address — garbage never reaches a transaction.
    if (!isSolanaAddress(intent.recipient)) {
      return { ok: false, rule: "transfer-recipient", detail: `recipient ${intent.recipient} is not an address` };
    }
    if (!limits.withdrawalAddresses || limits.withdrawalAddresses.length === 0) {
      return {
        ok: false,
        rule: "transfer-not-permitted",
        detail:
          "this wallet has no registered withdrawal addresses, so it cannot send funds out. " +
          "Register a destination in /grant, or move funds yourself by exporting the key (`warden recover`).",
      };
    }
    if (!limits.withdrawalAddresses.includes(intent.recipient)) {
      return {
        ok: false,
        rule: "transfer-recipient-allowlist",
        detail: `${intent.recipient} is not one of the registered withdrawal addresses`,
      };
    }
    if (intent.amountUsdg <= 0n) {
      return { ok: false, rule: "transfer-amount", detail: "transfer amount must be positive" };
    }
  }

  if (state.opsToday >= limits.maxOpsPerDay) {
    return { ok: false, rule: "ops-cap", detail: `${state.opsToday} ops in 24h >= ${limits.maxOpsPerDay}` };
  }

  // Per-op size ceiling and rolling daily cap, on the USDG-equivalent size.
  const notional = intent.kind === "swap" ? intent.notionalUsdg : intent.amountUsdg;
  if (notional > limits.perTradeUsdg) {
    return { ok: false, rule: "per-trade-cap", detail: `${notional} > ${limits.perTradeUsdg}` };
  }
  if (state.spentTodayUsdg + notional > limits.dailyUsdg) {
    return { ok: false, rule: "daily-cap", detail: `would exceed daily cap ${limits.dailyUsdg}` };
  }

  // Unknown equity is not low equity. Every other rule above still applies, but a
  // drawdown can only be measured against a book we can actually total.
  if (state.highWaterMarkUsdg > 0n && state.equityKnown !== false) {
    const drawdownBps = Number(
      ((state.highWaterMarkUsdg - state.equityUsdg) * 10_000n) / state.highWaterMarkUsdg,
    );
    if (drawdownBps >= limits.maxDrawdownBps) {
      return { ok: false, rule: "drawdown-breaker", detail: `${drawdownBps}bps >= ${limits.maxDrawdownBps}bps` };
    }
  }

  return { ok: true };
}
