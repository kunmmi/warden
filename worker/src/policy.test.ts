import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CASH, JUPITER } from "../../packages/core/src/index";
import { checkPolicy, type AgentLimits, type AgentState, type ExitContext, type ScoutContext, type TradeIntent } from "./policy";

// Real, well-formed base58 addresses: policy compares them EXACTLY (case-sensitive).
const ROUTER = JUPITER.programId;
const USDC = CASH.USDC;
const SOL = CASH.WSOL;
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const EVIL = "Evi1111111111111111111111111111111111111111";

const NOW = 1_800_000_000;

function limits(over: Partial<AgentLimits> = {}): AgentLimits {
  return {
    perTradeUsdg: 50_000_000n, // 50 USDC
    dailyUsdg: 500_000_000n, // 500 USDC
    allowedTargets: [ROUTER, USDC],
    allowedAssets: [USDC, SOL, BONK],
    maxDrawdownBps: 1_000, // 10%
    expiresAt: NOW + 86_400,
    maxOpsPerDay: 48,
    ...over,
  };
}

function state(over: Partial<AgentState> = {}): AgentState {
  return {
    spentTodayUsdg: 0n,
    opsToday: 0,
    highWaterMarkUsdg: 0n,
    equityUsdg: 0n,
    nowSec: NOW,
    ...over,
  };
}

function swap(over: Partial<Extract<TradeIntent, { kind: "swap" }>> = {}): TradeIntent {
  return {
    kind: "swap",
    target: ROUTER,
    sellToken: USDC,
    buyToken: SOL,
    sellAmountRaw: 25_000_000n,
    notionalUsdg: 25_000_000n,
    ...over,
  };
}

describe("checkPolicy", () => {
  it("approves a legal swap", () => {
    assert.deepEqual(checkPolicy(swap(), limits(), state()), { ok: true });
  });

  it("rejects after expiry, regardless of everything else", () => {
    const v = checkPolicy(swap(), limits(), state({ nowSec: NOW + 86_401 }));
    assert.equal(!v.ok && v.rule, "expiry");
  });

  it("rejects a target that is not allowlisted", () => {
    const v = checkPolicy(swap({ target: EVIL }), limits(), state());
    assert.equal(!v.ok && v.rule, "target-allowlist");
  });

  it("addresses are CASE-SENSITIVE — a case-folded program id is a different account", () => {
    // Base58 has no case-insensitive equivalence. Folding case here would let a
    // lookalike through and reject the real thing.
    const lowered = ROUTER.toLowerCase();
    assert.notEqual(lowered, ROUTER);
    assert.equal(checkPolicy(swap({ target: lowered }), limits(), state()).ok, false);
    const mint = BONK.toLowerCase();
    assert.equal(checkPolicy(swap({ buyToken: mint }), limits(), state()).ok, false);
  });

  it("rejects a swap involving a non-allowlisted asset", () => {
    const v = checkPolicy(swap({ buyToken: EVIL }), limits(), state());
    assert.equal(!v.ok && v.rule, "asset-allowlist");
  });

  it("rejects selling a token for itself", () => {
    const v = checkPolicy(swap({ sellToken: SOL, buyToken: SOL }), limits(), state());
    assert.equal(!v.ok && v.rule, "same-asset");
  });

  it("rejects a non-positive swap", () => {
    const v = checkPolicy(swap({ sellAmountRaw: 0n }), limits(), state());
    assert.equal(!v.ok && v.rule, "swap-amount");
    const v2 = checkPolicy(swap({ notionalUsdg: 0n }), limits(), state());
    assert.equal(!v2.ok && v2.rule, "swap-amount");
  });

  it("rejects a trade above the per-trade cap", () => {
    const v = checkPolicy(swap({ sellAmountRaw: 50_000_001n, notionalUsdg: 50_000_001n }), limits(), state());
    assert.equal(!v.ok && v.rule, "per-trade-cap");
  });

  it("allows a trade exactly at the per-trade cap", () => {
    assert.deepEqual(checkPolicy(swap({ sellAmountRaw: 50_000_000n, notionalUsdg: 50_000_000n }), limits(), state()), { ok: true });
  });

  it("rejects when the daily cap would be exceeded", () => {
    const v = checkPolicy(swap(), limits(), state({ spentTodayUsdg: 490_000_000n }));
    assert.equal(!v.ok && v.rule, "daily-cap");
  });

  it("counts existing spend toward the daily cap, not just this trade", () => {
    assert.deepEqual(checkPolicy(swap(), limits(), state({ spentTodayUsdg: 475_000_000n })), { ok: true });
  });

  it("trips the drawdown breaker at the threshold", () => {
    // HWM 1000, equity 900 → exactly 10% drawdown → halt
    const v = checkPolicy(swap(), limits(), state({ highWaterMarkUsdg: 1_000_000_000n, equityUsdg: 900_000_000n }));
    assert.equal(!v.ok && v.rule, "drawdown-breaker");
  });

  it("does not trip the breaker just below the threshold", () => {
    const v = checkPolicy(swap(), limits(), state({ highWaterMarkUsdg: 1_000_000_000n, equityUsdg: 901_000_000n }));
    assert.deepEqual(v, { ok: true });
  });

  it("ignores drawdown before any high-water mark exists", () => {
    assert.deepEqual(checkPolicy(swap(), limits(), state({ highWaterMarkUsdg: 0n, equityUsdg: 0n })), { ok: true });
  });

  /**
   * UNKNOWN equity is not LOW equity.
   *
   * When a held asset can't be valued — a memecoin whose pool got too thin — the
   * tick's equity figure is a partial sum with that holding simply missing.
   * Judging a drawdown on it reads the gap as a loss and rejects every intent
   * INCLUDING the sell that would clear the position.
   */
  describe("drawdown breaker on an unknown book", () => {
    // $8k of the $10k book is an unpriceable memecoin; the visible part is $2k.
    const partial = { highWaterMarkUsdg: 10_000_000_000n, equityUsdg: 2_000_000_000n };

    it("does NOT judge a drawdown when the book can't be totalled", () => {
      assert.deepEqual(checkPolicy(swap(), limits(), state({ ...partial, equityKnown: false })), { ok: true });
    });

    it("still trips on the same numbers when the book IS complete", () => {
      const v = checkPolicy(swap(), limits(), state({ ...partial, equityKnown: true }));
      assert.equal(!v.ok && v.rule, "drawdown-breaker", "a real 80% drawdown must still halt");
    });

    it("treats an absent flag as a known book, so existing callers are unchanged", () => {
      const v = checkPolicy(swap(), limits(), state(partial));
      assert.equal(!v.ok && v.rule, "drawdown-breaker");
    });

    it("an unknown book does not become a free pass — every other rule still applies", () => {
      const unknown = { ...partial, equityKnown: false };
      assert.equal(!checkPolicy(swap(), limits(), state({ ...unknown, opsToday: 48 })).ok, true, "ops cap");
      assert.equal(!checkPolicy(swap(), limits(), state({ ...unknown, spentTodayUsdg: 490_000_000n })).ok, true, "daily cap");
      assert.equal(!checkPolicy(swap(), limits(), state({ ...unknown, nowSec: 9_999_999_999 })).ok, true, "expiry");
    });
  });

  it("rejects once the daily ops budget is spent", () => {
    const v = checkPolicy(swap(), limits(), state({ opsToday: 48 }));
    assert.equal(!v.ok && v.rule, "ops-cap");
  });
});

/**
 * NEVER ENTER A POSITION YOU CANNOT EXIT.
 *
 * A token can buy fine and have no route back — a rugged pool, a frozen mint, a
 * route that vanished between two quotes. No cap helps once the money is in it.
 * The caller supplies a LIVE sell-side quote result; policy only ever reads it.
 */
describe("checkPolicy — the no-exit rule", () => {
  const exit = (buyHasExitRoute: boolean): ExitContext => ({ buyHasExitRoute });

  it("REFUSES a buy with no sell route back", () => {
    const v = checkPolicy(swap({ buyToken: BONK }), limits(), state(), undefined, exit(false));
    assert.equal(v.ok, false);
    assert.equal(v.ok === false && v.rule, "no-exit");
  });

  it("allows the buy when an exit route exists", () => {
    assert.equal(checkPolicy(swap({ buyToken: BONK }), limits(), state(), undefined, exit(true)).ok, true);
  });

  it("is inert when no context is passed — backtests and fixtures are unaffected", () => {
    assert.equal(checkPolicy(swap({ buyToken: BONK }), limits(), state()).ok, true);
  });

  it("refuses the buy BEFORE the position exists, and says why", () => {
    const v = checkPolicy(swap({ buyToken: BONK }), limits(), state(), undefined, exit(false));
    assert.equal(v.ok === false && v.detail.includes("never closed"), true);
  });

  it("still runs the asset allowlist first — an unlisted token fails on that, not this", () => {
    const v = checkPolicy(swap({ buyToken: EVIL }), limits(), state(), undefined, exit(false));
    assert.equal(v.ok === false && v.rule, "asset-allowlist");
  });
});

/**
 * THE SCOUT CEILING — buying something nobody can price.
 *
 * A token the tick couldn't value has a genuinely unknown worth. Carrying it at
 * cost keeps the book honest, but the drawdown breaker CANNOT see it move. The
 * budget is therefore the only control on this money, and it has to bite before
 * the position exists.
 */
describe("checkPolicy — the scout ceiling", () => {
  const base = limits();
  const scout = (over: Partial<ScoutContext> = {}): ScoutContext => ({
    limits: { enabled: true, budgetUsdg: 100_000_000n, perTokenUsdg: 25_000_000n },
    buyUnpriceable: true,
    existingCostUsdg: 0n,
    quarantinedUsdg: 0n,
    ...over,
  });

  it("allows an unpriceable buy inside the budget", () => {
    const v = checkPolicy(swap({ buyToken: BONK, notionalUsdg: 10_000_000n }), base, state(), scout());
    assert.equal(v.ok, true);
  });

  it("REFUSES an unpriceable buy when scout mode is off", () => {
    const v = checkPolicy(
      swap({ buyToken: BONK }),
      base,
      state(),
      scout({ limits: { enabled: false, budgetUsdg: 100_000_000n, perTokenUsdg: 25_000_000n } }),
    );
    assert.equal(v.ok === false && v.rule, "scout-budget");
  });

  it("REFUSES past the per-token ceiling, counting what's already sunk in", () => {
    const v = checkPolicy(swap({ buyToken: BONK, notionalUsdg: 10_000_000n }), base, state(), scout({ existingCostUsdg: 20_000_000n }));
    assert.equal(v.ok === false && v.rule, "scout-budget");
  });

  it("REFUSES past the total budget", () => {
    const v = checkPolicy(swap({ buyToken: BONK, notionalUsdg: 10_000_000n }), base, state(), scout({ quarantinedUsdg: 95_000_000n }));
    assert.equal(v.ok === false && v.rule, "scout-budget");
  });

  it("does NOT gate a buy of something the tick priced fine", () => {
    const v = checkPolicy(
      swap({ buyToken: BONK }),
      base,
      state(),
      scout({ buyUnpriceable: false, limits: { enabled: false, budgetUsdg: 0n, perTokenUsdg: 0n } }),
    );
    assert.equal(v.ok, true, "a priceable token is not scout business");
  });

  it("NEVER blocks the SELL of an unpriceable position — the exit stays open", () => {
    const v = checkPolicy(
      swap({ sellToken: BONK, buyToken: USDC }),
      base,
      state(),
      scout({ buyUnpriceable: false, quarantinedUsdg: 100_000_000n, limits: { enabled: false, budgetUsdg: 0n, perTokenUsdg: 0n } }),
    );
    assert.equal(v.ok, true);
  });

  it("runs AFTER the no-exit rule — an unsellable token fails on that first", () => {
    const v = checkPolicy(swap({ buyToken: BONK }), base, state(), scout(), { buyHasExitRoute: false });
    assert.equal(v.ok === false && v.rule, "no-exit", "the more fundamental refusal wins");
  });

  it("is inert when no context is passed — backtests and fixtures are unaffected", () => {
    assert.equal(checkPolicy(swap({ buyToken: BONK }), base, state()).ok, true);
  });
});

describe("checkPolicy — transfers and the withdrawal allowlist", () => {
  const DEST = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
  const OTHER = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
  const xfer = (over: Partial<Extract<TradeIntent, { kind: "transfer" }>> = {}): TradeIntent => ({
    kind: "transfer",
    target: USDC,
    recipient: DEST,
    amountUsdg: 25_000_000n,
    ...over,
  });
  const withDest = () => limits({ withdrawalAddresses: [DEST] });

  it("approves a transfer to a registered address", () => {
    assert.deepEqual(checkPolicy(xfer(), withDest(), state()), { ok: true });
  });

  it("an EMPTY list means no transfer permission at all", () => {
    const v = checkPolicy(xfer(), limits({ withdrawalAddresses: [] }), state());
    assert.equal(!v.ok && v.rule, "transfer-not-permitted");
    assert.match(!v.ok ? v.detail : "", /recover/);
  });

  it("an ABSENT list is treated as empty — no legacy free-form permission exists on Solana", () => {
    const v = checkPolicy(xfer(), limits(), state());
    assert.equal(!v.ok && v.rule, "transfer-not-permitted");
  });

  it("rejects a recipient that is not on the list", () => {
    const v = checkPolicy(xfer({ recipient: OTHER }), withDest(), state());
    assert.equal(!v.ok && v.rule, "transfer-recipient-allowlist");
  });

  it("matching is exact: a case-folded copy of a registered address is a different address", () => {
    const v = checkPolicy(xfer({ recipient: DEST.toLowerCase() }), withDest(), state());
    assert.equal(v.ok, false);
  });

  it("rejects a malformed recipient — garbage never reaches a transaction", () => {
    for (const bad of ["robins-other-wallet", "0xdeadbeef", "0x5555555555555555555555555555555555555555", ""]) {
      const v = checkPolicy(xfer({ recipient: bad }), withDest(), state());
      assert.equal(!v.ok && v.rule, "transfer-recipient", bad);
    }
  });

  it("rejects a zero transfer", () => {
    const v = checkPolicy(xfer({ amountUsdg: 0n }), withDest(), state());
    assert.equal(!v.ok && v.rule, "transfer-amount");
  });

  it("transfers obey the per-trade cap and count against the daily cap", () => {
    assert.equal(!checkPolicy(xfer({ amountUsdg: 50_000_001n }), withDest(), state()).ok, true);
    const daily = checkPolicy(xfer(), withDest(), state({ spentTodayUsdg: 490_000_000n }));
    assert.equal(!daily.ok && daily.rule, "daily-cap");
  });

  it("transfers still respect expiry and the ops cap", () => {
    const expired = checkPolicy(xfer(), withDest(), state({ nowSec: NOW + 86_401 }));
    assert.equal(!expired.ok && expired.rule, "expiry");
    const throttled = checkPolicy(xfer(), withDest(), state({ opsToday: 48 }));
    assert.equal(!throttled.ok && throttled.rule, "ops-cap");
  });

  it("the transfer target must still be allowlisted", () => {
    const v = checkPolicy(xfer({ target: EVIL }), withDest(), state());
    assert.equal(!v.ok && v.rule, "target-allowlist");
  });
});
