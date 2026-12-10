/**
 * warden worker — the 24/7 loop.
 *
 * tick: refresh settings → sync grant → read market → strategy intents → policy
 * check → (paper fill | quote → inspect → simulate → sign → send) → record
 *
 * TWO files are re-read every tick, so the web UI drives the worker with no
 * restarts:
 *   ~/.warden/grant.json     — create an agent wallet and the worker arms next
 *                              tick; the kill switch deletes it and trading
 *                              halts next tick
 *   ~/.warden/settings.json  — RPC, API keys, strategy and every trading knob
 *                              (see /settings in the web app). Connection
 *                              changes re-arm the executor; strategy changes
 *                              rebuild the strategy in place. Env vars remain
 *                              the fallback; precedence is file > env > default.
 *
 * Persistence: SQLite at ~/.warden/warden.db (node:sqlite) — no service, no keys.
 *
 * LIVE TRADING is opt-in twice over: settings.liveTradingEnabled must be true
 * AND the hot wallet must exist. Otherwise every approved intent is a paper fill.
 *
 * `--selftest` runs the full live pipeline up to the last step: a real Jupiter
 * quote, the transaction inspection, and an on-chain simulation — and then
 * STOPS. It never sends, so it is safe to run with an unfunded wallet.
 */

import { writeFileSync } from "node:fs";
import type { Connection } from "@solana/web3.js";
import {
  CASH,
  CASH_DECIMALS,
  JUPITER,
  STOCK_TOKENS,
  SOLANA_MAINNET,
  PRICE_DECIMALS,
  chainForId,
  priceToNumber,
  sellableAssets,
  tokenCoverage,
  uncoveredBasketSymbols,
  type PriceQuote,
  type StockToken,
  type StoredGrant,
} from "../../packages/core/src/index";
import { NoRouteError, createAgentExecutor, type AgentExecutor } from "./executor";
import { accrueAboveHwm } from "./fees";
import { archiveGrant, loadGrantFile } from "./grant";
import { ensureHome, homePaths } from "./home";
import { resolveLlm } from "./llm";
import { applyPaperIntent, type PaperPosition } from "./paper";
import {
  checkPolicy,
  type AgentLimits,
  type AgentState,
  type ExitContext,
  type ScoutContext,
  type TradeIntent,
} from "./policy";
import { connectionKey, resolveConfig, strategyKey, type ResolvedConfig } from "./settings";
import { BUILTIN_STRATEGIES, buildStrategy, watchTokensFor } from "./strategies/registry";
import { TRENCHER_DEFAULTS, type Candidate, type OpenPosition } from "./strategies/trencher";
import { customStrategiesDir, resolveStrategyFile } from "./strategies/custom";
import type { Holding, Snapshot, Strategy } from "./strategies/types";
import { isPaused, startTelegram } from "./telegram/service";
import { startNotifier } from "./telegram/notifier";
import { createStateRef, ensureLinkCode } from "./telegram/state";
import { readPositionRaw } from "./telegram/reads";
import { ensureSoul, getName } from "./soul";
import { positionValueUsdg, readPositions, type Position } from "./positions";
import { quarantineOf } from "./quarantine";
import { describeDiscovery, discoverTokens } from "./discovery";
import { keypairFromGrant, makeConnection, readAccountBalances, rpcUrlFor, type AccountBalances } from "./solana";
import { getQuote, hasExitRoute } from "./venues/jupiter";
import { readMarketPrices } from "./venues/prices";
import { applyFill } from "./basis";
import {
  addDecision,
  addEquity,
  addEvent,
  addFeeAccrual,
  addTrade,
  basisSymbols,
  getBasis,
  setBasis,
  newDecisionId,
  ensureAgent,
  type BasisMode,
  getAgentFinancials,
  getOpsToday,
  getPaperBook,
  getSpentTodayUsdg,
  getTransferredTodayUsdg,
  initStore,
  setPaperBook,
  setAgentName,
  setAgentHwm,
  setAgentStatus,
  clearTrenchEntry,
  getTrenchEntry,
  markPoolSeen,
  recentCandidates,
  recordCandidate,
  seenPools,
  setTrenchEntry,
  setPositions,
  type TradeRow,
} from "./store";

// Cash is USDC (6dp), so "USDG" — the unit every cap, balance and P&L figure is
// kept in — is exactly USDC's raw unit. Scale through cents so a float like
// 0.07 * 1e6 can't leak binary-fraction noise into a bigint.
const usdg = (v: number) => BigInt(Math.round(v * 100)) * 10n ** BigInt(CASH_DECIMALS - 2);
/** Exact bigint → decimal string at `decimals`, with no float in the path. */
function formatUnits(v: bigint, decimals: number): string {
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  const frac = (abs % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole}${frac ? "." + frac : ""}`;
}
const usdgNum = (v: bigint) => Number(formatUnits(v, CASH_DECIMALS));
const fmt = (v: bigint) => formatUnits(v, CASH_DECIMALS);

/** The one program the policy wall lets a swap target — Jupiter. */
function swapProgramFor(cfg: ResolvedConfig): string {
  void cfg; // single venue today; the parameter keeps call sites stable for a second one
  return JUPITER.programId;
}

function limitsFromGrant(grant: StoredGrant, watchTokens: readonly StockToken[]): AgentLimits {
  return {
    perTradeUsdg: usdg(grant.caps.perTradeUsdg),
    dailyUsdg: usdg(grant.caps.dailyUsdg),
    // Jupiter for swaps; the USDC mint is the `target` a transfer carries.
    allowedTargets: [JUPITER.programId, CASH.USDC],
    allowedAssets: [CASH.USDC, ...watchTokens.map((t) => t.address)],
    withdrawalAddresses: grant.withdrawalAddresses ?? [],
    maxDrawdownBps: grant.caps.maxDrawdownPct * 100,
    expiresAt: grant.expiresAt,
    maxOpsPerDay: grant.caps.maxOpsPerDay,
  };
}

/** Everything tied to the currently armed grant — dies with the kill switch. */
interface ActiveAgent {
  grant: StoredGrant;
  agentId: string;
  conn: Connection;
  /** Null unless live trading is on — paper mode never holds a signer. */
  executor: AgentExecutor | null;
  limits: AgentLimits;
}


async function main() {
  initStore();
  const selftest = process.argv.includes("--selftest");

  let active: ActiveAgent | null = null;

  /** Rebindable sink so the strategist can log into the armed agent's event feed. */
  const strategyNote = (level: "ok" | "warn", message: string) => {
    console.log(`[strategist:${level}] ${message}`);
    if (active) void addEvent(active.agentId, level, message);
  };

  let cfg = resolveConfig();
  let connKey = connectionKey(cfg);
  let stratKey = strategyKey(cfg);
  let watchTokens = watchTokensFor(cfg.basketSymbols, cfg.customTokens);

  // ── paper trading plumbing ────────────────────────────────────────────
  // Paper mode = no signer: fills simulate at live market prices.
  let lastPrices: Map<string, PriceQuote> = new Map();
  const paperActive = () => !!active && !active.executor && cfg.paperTradingEnabled;
  function paperPriceOf(
    token: string,
  ): { priceUsd: number; stale: boolean; source: PriceQuote["source"] } | null {
    const t = watchTokens.find((w) => w.address === token);
    const p = t ? lastPrices.get(t.symbol) : undefined;
    return p ? { priceUsd: priceToNumber(p.price), stale: p.stale, source: p.source } : null;
  }
  const paperSymbolOf = (token: string) =>
    watchTokens.find((w) => w.address === token)?.symbol ?? null;
  const paperPositionsOf = (shares: Record<string, { token: string; shares: number }>): PaperPosition[] =>
    Object.entries(shares).map(([symbol, v]) => ({ symbol, token: v.token, shares: v.shares }));

  function makeStrategy(c: ResolvedConfig): Strategy {
    return buildStrategy(c.strategy, {
      swapProgram: swapProgramFor(c),
      // Resolve legs against the full watch set, so a selected memecoin is a
      // leg a strategy can actually trade rather than a balance it can only see.
      universe: watchTokensFor(c.basketSymbols, c.customTokens),
      trench: {
        usdgToken: CASH.USDC as string,
        candidates: trenchCandidates,
        open: trenchOpen,
        liquidityOf: (token) => lastLiquidityUsd.get(token) ?? null,
      },
      usdg6: usdg,
      basketSymbols: c.basketSymbols,
      buyPerTickUsdg: c.buyPerTickUsdg,
      idleFloorUsdg: c.idleFloorUsdg,
      gapEnterBudgetUsdg: c.gapEnterBudgetUsdg,
      llm: {
        creds: resolveLlm(c),
        intervalMin: c.llmIntervalMin,
        maxActionUsdg: c.llmMaxActionUsdg,
        // Persist every strategist decision (survivor + drop) against the CURRENT
        // agent — the strategist stamps each survivor's intent with the id it wrote.
        onDecision: (d) => {
          if (active) return addDecision({ ...d, agent_id: active.agentId });
        },
      },
      onNote: strategyNote,
    });
  }
  let strategy = makeStrategy(cfg);

  /** Re-read settings.json; apply what changed without a restart. */
  async function refreshConfig(): Promise<void> {
    const next = resolveConfig();
    const nextConn = connectionKey(next);
    const nextStrat = strategyKey(next);

    if (nextConn !== connKey) {
      console.log("[settings] connection settings changed — re-arming");
      if (active) {
        await addEvent(active.agentId, "ok", "connection settings changed — re-arming executor");
        active = null; // syncGrant re-arms with the new RPC / live-trading setting this tick
      }
      connKey = nextConn;
    }
    if (nextStrat !== stratKey) {
      cfg = next; // makeStrategy reads the new values
      strategy = makeStrategy(next);
      watchTokens = watchTokensFor(next.basketSymbols, next.customTokens);
      console.log(`[settings] strategy settings applied — ${strategy.name}, venue ${next.swapVenue}`);
      if (active) {
        active.limits = limitsFromGrant(active.grant, watchTokens);
        await addEvent(active.agentId, "ok", `settings applied — strategy ${strategy.name}, venue ${next.swapVenue}`);
      }
      stratKey = nextStrat;
    }
    cfg = next;
  }

  let spentTodayUsdg = 0n;
  let opsToday = 0;
  let highWaterMarkUsdg = 0n;
  let lastNetworkUp = true;
  // A feedless holding never resolves, so warn ONCE while it's held rather than
  // every tick forever. Resets when the book is valuable again.
  let notedUnpriced = false;
  let lastEquityUsdg = 0n; // updated each tick; used by chat-triggered trades
  // What the tick could NOT price this cycle (lowercased addresses), and the
  // total cost already sitting in such positions. Written from the real price
  // map each tick and read by the scout ceiling — deliberately NOT reachable
  // from an intent, so a strategy can't declare its own target priceable.
  let lastUnpriceable: Set<string> = new Set();
  let lastQuarantinedUsdg = 0n;
  // Whether that figure is the WHOLE book. False while a held asset can't be
  // valued — the total is then a partial sum, and judging a drawdown on it would
  // read the missing asset as a loss and refuse the very sell that clears it.
  let lastEquityKnown = true;
  let lastLamports = 0n; // updated each tick; feeds the low-SOL Telegram alert
  let notifierHandle: ReturnType<typeof startNotifier> | null = null;

  // Tokens the market REFUSED to price, symbol → reason. Reported when the set
  // changes rather than every tick, and reused to explain why the book can't be
  // valued instead of a useless "no price".
  let poolRefusals = new Map<string, string>();
  let lastRefusalKey: string | null = null;

  /**
   * Read prices for the watch set. This is the ONLY place a price enters the
   * system. Every quote it returns has passed the depth floor and the
   * cross-source divergence band; anything that didn't comes back as a refusal
   * with a reason, and stays unpriced. Refusing is the safe outcome — equity and
   * the drawdown breaker read these numbers.
   */
  async function readMarket(agentId: string): Promise<{ prices: Map<string, PriceQuote>; failed: boolean }> {
    const m = await readMarketPrices(watchTokens, {
      minLiquidityUsd: cfg.minPoolLiquidityUsdg,
      maxDivergenceBps: cfg.maxPriceDivergenceBps,
    });
    if (m.failed) return { prices: new Map(), failed: true };
    // Depth per token, so a trench exit can tell a drain from a price move.
    for (const t of watchTokens) {
      const liq = m.liquidityUsd.get(t.symbol);
      if (liq !== undefined) lastLiquidityUsd.set(t.address, liq);
    }
    poolRefusals = m.refusals;
    // Key on WHICH tokens are refused, never the prose: the reasons embed live
    // pool balances, so a key built from them would change every time anyone
    // trades and become a warn row every tick, burying the ones that matter.
    const key = [...m.refusals.keys()].sort().join("|");
    if (key !== lastRefusalKey) {
      lastRefusalKey = key;
      if (m.refusals.size > 0) {
        const lines = [...m.refusals].map(([sym, why]) => `${sym} (${why})`).join("; ");
        console.log(`[price] refusing to value ${lines}`);
        await addEvent(
          agentId,
          "warn",
          `won't put a price on ${lines}. A price off a pool that shallow can be moved by ` +
            `whoever wants to move it, and it would feed your equity and drawdown breaker — ` +
            `so it stays unpriced rather than wrong.`,
        );
      }
    }
    return { prices: m.prices, failed: false };
  }

  /** Depth per token from the last pool read — what an exit judges a drain against. */
  const lastLiquidityUsd = new Map<string, number>();

  /**
   * Candidates the trencher may enter.
   *
   * GATED TO PAPER MODE, deliberately. In live mode a token must be added in
   * /settings and selected in the basket before anything can touch it — that is
   * the wall, and discovery must not become a way around it. Paper mode moves no
   * real funds, so there is nothing to route around: it is the one place a
   * discovery feed can drive entries without weakening anything.
   *
   * Live trenching is reachable, it just costs the owner the same two deliberate
   * steps as any other token. That is the feature, not a limitation.
   */
  function trenchCandidates(): Candidate[] {
    if (!paperActive()) return [];
    const nowSec = Math.floor(Date.now() / 1000);
    const out: Candidate[] = [];
    for (const c of recentCandidates(TRENCHER_DEFAULTS.maxAgeSec, 25)) {
      const quote = lastPrices.get(c.symbol);
      out.push({
        symbol: c.symbol,
        token: c.address as string,
        decimals: c.decimals,
        // Priceable means THIS tick could price it, not that discovery once
        // could — a pool that has since thinned must not still read as fine.
        priceable: !!quote && quote.price > 0n,
        liquidityUsd: lastLiquidityUsd.get(c.address) ?? c.liquidityUsd,
        fdvUsd: c.fdvUsd,
        ageSec: Math.max(0, nowSec - c.firstSeen),
        price: quote?.price ?? 0n,
      });
    }
    return out;
  }

  /**
   * Open trench positions, with the baseline their exits are judged against.
   *
   * Entry PRICE comes from the cost-basis ledger rather than a stored copy: that
   * ledger already tracks exactly what was paid per raw unit and survives
   * partial fills, so a second copy could only ever disagree with it.
   */
  function trenchOpen(): OpenPosition[] {
    if (!active) return [];
    const mode: BasisMode = paperActive() ? "paper" : "live";
    const out: OpenPosition[] = [];
    for (const t of watchTokens) {
      const basis = getBasis(active.agentId, mode, t.symbol);
      if (basis.qtyRaw <= 0n || basis.costUsdg <= 0n) continue;
      const entry = getTrenchEntry(active.agentId, mode, t.symbol);
      if (!entry) continue; // not a trench entry — another strategy's position
      // costUsdg(6dp) / qty(10^dec) → USD per whole token at PRICE_DECIMALS.
      const entryPrice =
        (basis.costUsdg * 10n ** BigInt(t.decimals + PRICE_DECIMALS - CASH_DECIMALS)) / basis.qtyRaw;
      out.push({
        symbol: t.symbol,
        token: t.address,
        entryPrice,
        entryLiquidityUsd: entry.liquidityUsd,
        entrySec: entry.entrySec,
        costUsdg: basis.costUsdg,
      });
    }
    return out;
  }

  /**
   * Discovery — a slow, separate poll that only ever produces a MESSAGE.
   *
   * Deliberately not on the trading tick: DexScreener's free tier is rate
   * limited, and a poll that starved pricing of its allowance would trade one
   * feature for another the owner is more likely to rely on.
   *
   * Nothing here can trade. A surfaced token costs the owner the same two
   * deliberate steps as one they found themselves: add it in /settings, then
   * select it in the basket. That is the point, not a limitation.
   */
  let lastDiscoveryAt = 0;
  async function runDiscovery(agentId: string, conn: Connection): Promise<void> {
    if (!cfg.discoveryEnabled) return;
    // No account or key needed — DexScreener's profile feed is public.
    const nowSec = Math.floor(Date.now() / 1000);
    if (nowSec - lastDiscoveryAt < cfg.discoveryIntervalMin * 60) return;
    lastDiscoveryAt = nowSec;

    const found = await discoverTokens({
      conn,
      guard: { minLiquidityUsdg: usdg(cfg.minPoolLiquidityUsdg) },
      seen: seenPools(),
      known: watchTokens,
    });

    for (const d of found) {
      // Persist BEFORE announcing. If the notification fails we'd rather stay
      // quiet than repeat ourselves every poll — a feed that duplicates stops
      // being read, and the owner can always look the token up.
      markPoolSeen(d.token, d.symbol);
      // Record the NUMBERS too, not just that we saw it, so a strategy asking "is
      // this worth entering" isn't working from figures newer than the ones the
      // owner was told about.
      recordCandidate({
        address: d.token,
        symbol: d.symbol,
        decimals: d.decimals,
        liquidityUsd: d.liquidityUsdg === null ? 0 : Number(d.liquidityUsdg) / 1e6,
        fdvUsd: d.fdvUsd ?? 0,
        firstSeen: 0, // the store stamps this itself
      });
      const line = describeDiscovery(d);
      console.log(`[discovery] ${line}`);
      await addEvent(agentId, "ok", `${line} — I can't trade it until you add it in /settings.`);
    }
  }

  /**
   * Reconcile in-memory state with the grant file. Returns true if an agent is
   * armed after the sync. Kill switch = grant file deleted by web's DELETE.
   */
  async function syncGrant(): Promise<boolean> {
    const grant = loadGrantFile();

    if (!grant) {
      if (active) {
        console.log("[kill] grant gone — agent wallet disarmed, trading halted");
        await setAgentStatus(active.agentId, "killed");
        await addEvent(
          active.agentId,
          "warn",
          "KILL SWITCH — grant discarded; trading halted (the wallet and its funds are untouched — use `warden recover` to move them)",
        );
        active = null;
      }
      return false;
    }

    const unchanged =
      active &&
      active.grant.wallet === grant.wallet &&
      active.grant.grantedAt === grant.grantedAt;
    if (unchanged) return true;

    const chain = chainForId(grant.chainId);
    const rpc = rpcUrlFor(grant.chainId, cfg);
    const agentId = await ensureAgent(grant);
    // The soul's name is the source of truth — mirror it onto the roster.
    ensureSoul();
    await setAgentName(agentId, getName());

    const conn = makeConnection(rpc);

    // LIVE TRADING needs three things at once: the owner's explicit switch, a key
    // that provably belongs to the wallet, and mainnet (Jupiter has no devnet
    // market, so a "live" devnet agent could only ever fail). Anything short of
    // that stays paper — loudly, never silently.
    let executor: AgentExecutor | null = null;
    if (cfg.liveTradingEnabled) {
      if (grant.chainId !== SOLANA_MAINNET) {
        console.log("[worker] live trading is on but the grant is not mainnet — staying in paper mode");
        await addEvent(agentId, "warn", "live trading needs a mainnet grant (Jupiter has no devnet market) — staying in paper mode");
      } else {
        try {
          const keypair = keypairFromGrant(grant);
          executor = createAgentExecutor({ keypair, conn, jupiter: { apiKey: cfg.jupiterApiKey } });
          console.log(`[worker] LIVE — signing as ${executor.address} on ${chain.label}`);
        } catch (e) {
          const why = e instanceof Error ? e.message : String(e);
          console.log(`[worker] live trading refused: ${why} — staying in paper mode`);
          await addEvent(agentId, "err", `live trading refused: ${why} — staying in paper mode`);
        }
      }
    } else {
      console.log(
        cfg.paperTradingEnabled
          ? "[worker] PAPER MODE — fills simulate at live prices, nothing signs. Set liveTradingEnabled in /settings to trade for real."
          : "[worker] practice mode — policy + quotes still run, nothing fills (paper trading is off).",
      );
    }

    active = {
      grant,
      agentId,
      conn,
      executor,
      limits: limitsFromGrant(grant, watchTokens),
    };
    spentTodayUsdg = usdg(await getSpentTodayUsdg(agentId));
    opsToday = await getOpsToday(agentId);
    // HWM is persistent — a restart must not forget the peak, or the breaker
    // re-arms low and the fee ledger double-charges old profit.
    highWaterMarkUsdg = usdg((await getAgentFinancials(agentId)).hwmUsdg);
    await setAgentStatus(agentId, "armed");
    await addEvent(
      agentId,
      executor ? "warn" : "ok",
      executor
        ? `🔴 LIVE — real swaps from ${executor.address.slice(0, 6)}…${executor.address.slice(-4)}. Caps: ` +
            `${grant.caps.perTradeUsdg} USDC/trade, ${grant.caps.dailyUsdg}/day. Only what's in the wallet is at risk.`
        : `grant armed — paper mode, spent ${fmt(spentTodayUsdg)} USDG / ${opsToday} ops in trailing 24h`,
    );
    return true;
  }

  // Best-effort token → symbol for decision labels (unknown tokens → undefined).
  const symbolOfToken = (addr?: string): string | undefined => {
    if (!addr) return undefined;
    const lc = addr;
    return (
      watchTokens.find((t) => t.address === lc)?.symbol ??
      STOCK_TOKENS.find((t) => t.address === lc)?.symbol
    );
  };

  /** Derive a decision's {action, symbol, size} from a typed intent — no model
   * text, just the structure, so deterministic strategies + chat are attributable. */
  function describeIntent(intent: TradeIntent): { action: string; symbol?: string; sizeUsdg: number } {
    if (intent.kind === "swap") {
      const buyingStock = intent.buyToken !== CASH.USDC;
      return {
        action: buyingStock ? "buy" : "sell",
        symbol: symbolOfToken(buyingStock ? intent.buyToken : intent.sellToken),
        sizeUsdg: usdgNum(intent.notionalUsdg),
      };
    }
    return { action: "transfer", sizeUsdg: usdgNum(intent.amountUsdg) };
  }

  /** Guarantee the intent carries a decisionId + a persisted decision row before it
   * hits the wall. No-op when already stamped — the strategist journals its own
   * survivors (with the model's reason); this covers deterministic strategies,
   * chat, and selftest so EVERY trade is attributable to a decision. */
  async function ensureDecision(intent: TradeIntent, source: string, reason?: string): Promise<void> {
    if (intent.decisionId || !active) return;
    const id = newDecisionId();
    intent.decisionId = id;
    const d = describeIntent(intent);
    await addDecision({ id, agent_id: active.agentId, source, symbol: d.symbol, action: d.action, size_usdg: d.sizeUsdg, reason });
  }

  /**
   * Book one stock fill against the running weighted-average cost basis and
   * return the columns that describe it. This is what makes "did that trade make
   * money" a number: a buy adds cost, a sell books realized P&L against the
   * average and shrinks the basis pro-rata (see basis.ts for the exact identity).
   */
  function bookFill(
    agentId: string,
    mode: BasisMode,
    f: { side: "buy" | "sell"; symbol: string; qtyRaw: bigint; cashUsdg: bigint; priceUsd: number },
    source: "paper" | "quote",
  ): Pick<TradeRow, "fill_side" | "fill_qty_raw" | "fill_price_usd" | "realized_pnl_usdg" | "basis_source"> {
    const prev = getBasis(agentId, mode, f.symbol);
    const r = applyFill(prev, { side: f.side, qtyRaw: f.qtyRaw, cashUsdg: f.cashUsdg });
    setBasis(agentId, mode, f.symbol, r.basis);

    // Trench bookkeeping. The baseline is stamped on the FIRST buy only (the
    // insert is ON CONFLICT DO NOTHING), so topping up doesn't quietly reset the
    // stop-loss reference to a worse price — which would turn averaging down
    // into a way of never stopping out.
    if (cfg.strategy === "trencher") {
      const tok = watchTokens.find((t) => t.symbol === f.symbol);
      if (f.side === "buy" && tok) {
        setTrenchEntry(agentId, mode, f.symbol, lastLiquidityUsd.get(tok.address) ?? 0);
      }
      // Flat again: forget the baseline so a later re-entry starts fresh rather
      // than being judged against a position that closed hours ago.
      if (f.side === "sell" && r.basis.qtyRaw <= 0n) clearTrenchEntry(agentId, mode, f.symbol);
    }
    if (r.basisUnknown) {
      // A holding with no tracked cost (opened before basis existed, or drifted).
      // Say so rather than reporting a number we can't stand behind.
      void addEvent(
        agentId,
        "warn",
        `sold ${f.symbol} with no cost basis on record — P&L for that trade isn't attributable (position predates basis tracking)`,
      );
    }
    return {
      fill_side: f.side,
      fill_qty_raw: f.qtyRaw.toString(),
      fill_price_usd: f.priceUsd,
      // Left NULL for buys (nothing realized) AND for unbacked sells (cost
      // unknown), so the realized sum only ever contains figures we can defend.
      realized_pnl_usdg: f.side === "sell" && !r.basisUnknown ? usdgNum(r.realizedUsdg) : undefined,
      basis_source: source,
    };
  }

  /**
   * What the scout ceiling needs to judge THIS intent — built from what the tick
   * actually managed to price, never from anything the intent claims.
   *
   * `lastUnpriceable` is written by the tick each cycle from readPositions +
   * mergePoolPrices. A strategy cannot reach it, which is the whole point: the
   * budget on unpriceable positions must not be bypassable by the code it bounds.
   *
   * Returns undefined for non-swaps, so transfers are untouched.
   */
  function scoutContextFor(intent: TradeIntent): ScoutContext | undefined {
    if (intent.kind !== "swap" || !active) return undefined;
    const symbol = symbolOfToken(intent.buyToken);
    const buyUnpriceable = lastUnpriceable.has(intent.buyToken);
    return {
      limits: {
        enabled: cfg.scoutEnabled,
        budgetUsdg: usdg(cfg.scoutBudgetUsdg),
        perTokenUsdg: usdg(cfg.scoutPerTokenUsdg),
      },
      buyUnpriceable,
      existingCostUsdg:
        symbol !== undefined
          ? getBasis(active.agentId, paperActive() ? "paper" : "live", symbol).costUsdg
          : 0n,
      quarantinedUsdg: lastQuarantinedUsdg,
    };
  }

  /** Token decimals by mint — registry first, then the owner's own tokens. */
  function decimalsOf(mint: string): number {
    return (
      watchTokens.find((t) => t.address === mint)?.decimals ??
      STOCK_TOKENS.find((t) => t.address === mint)?.decimals ??
      (mint === CASH.USDC ? CASH_DECIMALS : 9)
    );
  }

  /**
   * "Can I get back out of what I'm about to buy?" — answered from LIVE Jupiter
   * quotes, never assumed. Only buys of a non-cash token need it. Any failure to
   * find out (network, no route) is "no exit": the safe answer is no.
   */
  async function exitContextFor(intent: TradeIntent): Promise<ExitContext | undefined> {
    if (intent.kind !== "swap" || intent.buyToken === CASH.USDC) return undefined;
    const jup = { apiKey: cfg.jupiterApiKey };
    try {
      const buy = await getQuote(
        { inputMint: intent.sellToken, outputMint: intent.buyToken, amount: intent.sellAmountRaw, slippageBps: cfg.slippageBps },
        jup,
      );
      if (!buy) return { buyHasExitRoute: false };
      const exit = await hasExitRoute(
        { tokenMint: intent.buyToken, cashMint: CASH.USDC, tokenAmountRaw: buy.outAmount, slippageBps: cfg.slippageBps },
        jup,
      );
      return { buyHasExitRoute: exit.ok };
    } catch {
      return { buyHasExitRoute: false };
    }
  }

  async function processIntent(
    intent: TradeIntent,
    equityUsdg: bigint,
    equityKnown = true,
  ): Promise<void> {
    if (!active) return;
    const { agentId, limits, executor } = active;
    const decision_id = intent.decisionId;
    // Every trade this intent writes — approved, rejected, paper, landed, reverted —
    // carries the same decision link, so the ledger is joinable to the reasoning.
    const recordTrade = (row: TradeRow) => addTrade({ ...row, decision_id });
    const state: AgentState = {
      spentTodayUsdg,
      opsToday,
      highWaterMarkUsdg,
      equityUsdg,
      equityKnown,
      nowSec: Math.floor(Date.now() / 1000),
    };
    const verdict = checkPolicy(intent, limits, state, scoutContextFor(intent), await exitContextFor(intent));
    const notional = intent.kind === "swap" ? intent.notionalUsdg : intent.amountUsdg;
    const tradeTarget = intent.target;

    if (!verdict.ok) {
      console.log(`[policy] REJECTED ${intent.kind}: ${verdict.rule} — ${verdict.detail}`);
      await addEvent(agentId, "warn", `policy rejected ${intent.kind}: ${verdict.rule} — ${verdict.detail}`);
      await recordTrade({
        agent_id: agentId,
        kind: intent.kind,
        target: tradeTarget,
        sell_token: intent.kind === "swap" ? intent.sellToken : undefined,
        buy_token: intent.kind === "swap" ? intent.buyToken : undefined,
        amount_usdg: usdgNum(notional),
        status: "rejected",
        reject_rule: verdict.rule,
      });
      return;
    }

    if (!executor) {
      if (!cfg.paperTradingEnabled) {
        console.log(`[policy] approved ${intent.kind} — execution stubbed (live trading off, paper trading off)`);
        return;
      }
      // ── PAPER FILL: same wall, simulated execution at the live market price ──
      const bookRow = await getPaperBook(agentId, cfg.paperStartUsdg);
      const fill = applyPaperIntent(
        intent,
        { cashUsdg: bookRow.cashUsdg, vaultUsdg: bookRow.vaultUsdg, hwmUsdg: bookRow.hwmUsdg },
        paperPositionsOf(bookRow.shares),
        {
          priceUsdOf: paperPriceOf,
          symbolOf: paperSymbolOf,
          usdgAddress: CASH.USDC,
          slippageBps: cfg.slippageBps,
          notionalUsdg: usdgNum(notional),
        },
      );
      if (!fill.ok) {
        console.log(`[paper] refused ${intent.kind}: ${fill.reason}`);
        await addEvent(agentId, "warn", `paper fill refused: ${fill.reason}`);
        await recordTrade({
          agent_id: agentId,
          kind: intent.kind,
          target: intent.target,
          amount_usdg: usdgNum(notional),
          status: "rejected",
          reject_rule: `paper: ${fill.reason}`,
        });
        return;
      }
      await setPaperBook(agentId, {
        cashUsdg: fill.book.cashUsdg,
        vaultUsdg: fill.book.vaultUsdg,
        hwmUsdg: bookRow.hwmUsdg,
        shares: Object.fromEntries(fill.positions.map((p) => [p.symbol, { token: p.token, shares: p.shares }])),
      });
      spentTodayUsdg += notional;
      opsToday += 1;
      console.log(`[paper] ${fill.receipt}`);
      await addEvent(agentId, "ok", `📜 ${fill.receipt} — inside the wall, nothing signed`);
      // Book the fill against the running cost basis. Paper fills are EXACT (we
      // know the amount and the cash), so realized P&L here is the real thing.
      const booked = fill.fill
        ? bookFill(
            agentId,
            "paper",
            {
              side: fill.fill.side,
              symbol: fill.fill.symbol,
              // Whole tokens → raw units at the token's own decimals, the same
              // unit a live balance and the trench entry price are measured in.
              qtyRaw: BigInt(Math.round(fill.fill.shares * 10 ** decimalsOf(fill.fill.token))),
              cashUsdg: usdg(fill.fill.cashUsdg),
              priceUsd: fill.fill.priceUsd,
            },
            "paper",
          )
        : null;
      // The paper book rounds quantities to 6dp while basis tracks exact raw
      // units, so a fully-closed position can leave sub-dust basis behind. The
      // book is the source of truth for what's held: if the symbol is gone from
      // it, the basis is flat too — otherwise stale dust would silently become
      // the cost of the NEXT position in that symbol.
      if (fill.fill && !fill.positions.some((p) => p.symbol === fill.fill!.symbol)) {
        setBasis(agentId, "paper", fill.fill.symbol, { qtyRaw: 0n, costUsdg: 0n });
      }
      await recordTrade({
        agent_id: agentId,
        kind: intent.kind,
        target: intent.target,
        sell_token: intent.kind === "swap" ? intent.sellToken : undefined,
        buy_token: intent.kind === "swap" ? intent.buyToken : undefined,
        amount_usdg: usdgNum(notional),
        status: "paper",
        sim_quote_out: fill.receipt,
        ...(booked ?? {}),
      });
      return;
    }

    // ── LIVE ───────────────────────────────────────────────────────────────
    // Reserve spend/ops BEFORE the await-heavy execution and roll back on
    // failure. Incrementing only after success opens a TOCTOU window: a chat
    // trade interleaved with a tick could both pass checkPolicy against the
    // same stale spentTodayUsdg and overshoot the daily cap by one action.
    spentTodayUsdg += notional;
    opsToday += 1;

    try {
      let signature: string;
      let sim: Pick<TradeRow, "sim_quote_out" | "sim_min_out" | "sim_fee_tier" | "sim_gas"> = {};
      // Fill economics for cost basis, taken from the pre-trade quote (we don't
      // parse receipts yet) — recorded as basis_source 'quote' so analysis never
      // mistakes an estimate for a settled figure.
      let liveFill: { side: "buy" | "sell"; symbol: string; qtyRaw: bigint; cashUsdg: bigint; priceUsd: number } | null = null;

      if (intent.kind === "swap") {
        // quote → inspect → simulate → sign → send → confirm, all inside the
        // executor (see executor.ts). A refusal at any step throws before a
        // signature exists.
        const out = await executor.swap({
          sellMint: intent.sellToken,
          buyMint: intent.buyToken,
          sellAmountRaw: intent.sellAmountRaw,
          slippageBps: cfg.slippageBps,
          maxPriceImpactBps: cfg.maxPriceImpactBps,
          priorityFeeMicroLamports: cfg.priorityFeeMicroLamports > 0 ? cfg.priorityFeeMicroLamports : undefined,
        });
        signature = out.signature;
        const q = out.quote;
        sim = { sim_quote_out: q.outAmount.toString(), sim_min_out: q.minOutAmount.toString() };
        // The accounting assumes EXACTLY ONE leg is USDC cash; a token→token swap
        // has none, and mixing decimals would be a large error. Book nothing
        // rather than book nonsense.
        const sellIsCash = intent.sellToken === CASH.USDC;
        const buyIsCash = intent.buyToken === CASH.USDC;
        if (sellIsCash !== buyIsCash) {
          const tokenMint = sellIsCash ? intent.buyToken : intent.sellToken;
          const symbol = symbolOfToken(tokenMint);
          // The RECEIVED side uses the worst-case floor, not the quote: a fill can
          // come in worse than quoted but never better, so this is the
          // conservative figure. Erring optimistic would understate every loss.
          const qtyRaw = sellIsCash ? q.minOutAmount : intent.sellAmountRaw;
          const cashUsdg = sellIsCash ? intent.sellAmountRaw : q.minOutAmount;
          if (symbol && qtyRaw > 0n) {
            liveFill = {
              side: sellIsCash ? "buy" : "sell",
              symbol,
              qtyRaw,
              cashUsdg,
              priceUsd: Number(cashUsdg) / 1e6 / (Number(qtyRaw) / 10 ** decimalsOf(tokenMint)),
            };
          }
        } else {
          await addEvent(agentId, "warn", "swap has no USDC leg — cost basis not booked for this fill");
        }
        await addEvent(
          agentId,
          "ok",
          `simulated ✓ Jupiter ${q.route.join(" → ") || "route"} · out ${q.outAmount} (min ${q.minOutAmount}) · impact ${q.priceImpactBps}bps`,
        );
      } else {
        // USDC leaving the wallet — user-confirmed in chat, recipient must be on
        // the grant's withdrawal allowlist (checkPolicy already enforced that).
        signature = await executor.transferCash(intent.recipient, intent.amountUsdg);
      }

      console.log(`[execute] ${intent.kind} landed: ${signature}`);
      await addEvent(agentId, "ok", `${intent.kind} landed (${fmt(notional)} USDG): ${signature}`);
      // Only a LANDED swap moves the basis — a failure must never book P&L.
      const booked = liveFill ? bookFill(agentId, "live", liveFill, "quote") : null;
      await recordTrade({
        agent_id: agentId,
        kind: intent.kind,
        target: intent.target,
        sell_token: intent.kind === "swap" ? intent.sellToken : undefined,
        buy_token: intent.kind === "swap" ? intent.buyToken : undefined,
        amount_usdg: usdgNum(notional),
        tx_hash: signature,
        status: "landed",
        ...sim,
        ...(booked ?? {}),
      });
    } catch (e) {
      // Roll back the optimistic reservation — the money didn't move.
      spentTodayUsdg -= notional;
      opsToday -= 1;
      const msg = e instanceof Error ? e.message : String(e);
      if (e instanceof NoRouteError) {
        console.log(`[quote] ${msg} — skipped`);
        await addEvent(agentId, "warn", `${msg} — swap skipped`);
        await recordTrade({
          agent_id: agentId,
          kind: intent.kind,
          target: intent.target,
          sell_token: intent.kind === "swap" ? intent.sellToken : undefined,
          buy_token: intent.kind === "swap" ? intent.buyToken : undefined,
          amount_usdg: usdgNum(notional),
          status: "rejected",
          reject_rule: "no-route",
        });
        return;
      }
      // Distinguish a genuine on-chain failure from a refusal BEFORE anything was
      // sent (inspection, simulation, RPC) so the owner isn't told "failed
      // on-chain" for something that never reached the chain. The short reason
      // rides on reject_rule (the notifier + dashboard already read it).
      const onChain = /failed on-chain/i.test(msg);
      const reason = onChain ? msg.slice(0, 90) : `didn't send: ${msg.replace(/\s+/g, " ").slice(0, 80)}`;
      console.error(`[execute] ${intent.kind} failed:`, msg);
      await addEvent(agentId, "err", `${intent.kind} ${onChain ? "failed on-chain" : "stopped before sending"}: ${msg.slice(0, 200)}`);
      await recordTrade({
        agent_id: agentId,
        kind: intent.kind,
        target: intent.target,
        amount_usdg: usdgNum(notional),
        status: "reverted",
        reject_rule: reason,
      });
    }
  }

  function heartbeat(slot: bigint) {
    try {
      ensureHome();
      const mode = paperActive() ? "paper" : active?.executor ? "live" : "idle";
      // `block` is the key the dashboard has always read; on Solana it carries the slot.
      writeFileSync(
        homePaths.heartbeat(),
        JSON.stringify({ at: Math.floor(Date.now() / 1000), block: slot.toString(), mode }),
        "utf8",
      );
    } catch {
      // heartbeat is best-effort telemetry — never let it kill the loop
    }
  }

  // A read-only connection for ticks where no agent is armed yet (heartbeat only).
  let idleConn: { url: string; conn: Connection } | null = null;
  function connFor(): Connection {
    if (active) return active.conn;
    const url = rpcUrlFor(SOLANA_MAINNET, cfg);
    if (!idleConn || idleConn.url !== url) idleConn = { url, conn: makeConnection(url) };
    return idleConn.conn;
  }

  async function tick() {
    await refreshConfig();
    const armed = await syncGrant();

    // The slot doubles as the liveness probe: if the RPC can't answer, nothing
    // else this tick can be trusted either.
    let slot = 0n;
    let networkUp = true;
    try {
      slot = BigInt(await connFor().getSlot());
    } catch {
      networkUp = false;
    }
    heartbeat(slot);
    console.log(`[tick] ${chainForId(active?.grant.chainId ?? SOLANA_MAINNET).label} slot ${slot} · rpc ${networkUp ? "up" : "DOWN"}`);

    if (active && networkUp !== lastNetworkUp) {
      await addEvent(
        active.agentId,
        networkUp ? "ok" : "warn",
        networkUp ? "RPC recovered — resuming" : "RPC unreachable — all trading paused",
      );
    }
    lastNetworkUp = networkUp;

    if (!armed || !active) return;
    if (!networkUp) return;
    const { grant, agentId, conn } = active;

    if (Math.floor(Date.now() / 1000) >= grant.expiresAt) {
      console.log("[expiry] grant expired — agent retired");
      await setAgentStatus(agentId, "expired");
      await addEvent(agentId, "warn", "grant expired — agent retired (create a new wallet grant to redeploy)");
      active = null;
      return;
    }

    // Prices land BEFORE anything reads one, so positions, equity, paper fills
    // and the strategy all see the same map.
    const market = await readMarket(agentId);
    if (market.failed) {
      console.log("[tick] price sources unreachable — holding (equity + breaker skipped, not a real drawdown)");
      await addEvent(agentId, "warn", "price sources unreachable this tick — trading + equity paused (fail-closed); this is a data gap, not a loss");
      return;
    }
    lastPrices = market.prices;

    const paper = paperActive();
    let balances: { lamports: bigint; cashUsdg: bigint };
    let positions: Position[];
    // Symbols the account HOLDS but couldn't be valued this tick (price source
    // failed). Valuing them at 0 would crater equity and can trip the drawdown
    // breaker on a transient hiccup — so a non-empty list means "hold this tick".
    let missingPrice: string[] = [];
    // Held assets the market REFUSED to price (too shallow, sources disagree).
    // Separate because this does not resolve by waiting — see the quarantine below.
    let unpricedByDesign: string[] = [];
    if (paper) {
      // The book IS the paper ledger, marked to market at the live price.
      const bookRow = await getPaperBook(agentId, cfg.paperStartUsdg);
      balances = { lamports: 0n, cashUsdg: usdg(bookRow.cashUsdg) };
      positions = [];
      for (const p of paperPositionsOf(bookRow.shares)) {
        if (p.shares <= 0) continue;
        const px = paperPriceOf(p.token);
        if (!px) {
          // Priced-then-refused is a quarantine case; never-priced is a data gap.
          (poolRefusals.has(p.symbol) ? unpricedByDesign : missingPrice).push(p.symbol);
          continue;
        }
        const decimals = decimalsOf(p.token);
        const rawBalance = BigInt(Math.round(p.shares * 10 ** decimals));
        const price = market.prices.get(p.symbol)!.price;
        positions.push({
          symbol: p.symbol,
          token: p.token,
          rawBalance,
          decimals,
          price,
          priceStale: px.stale,
          priceSource: px.source,
          // Same helper the funded path uses, so paper and live can't drift into
          // two different definitions of what a position is worth.
          valueUsdg: positionValueUsdg({ rawBalance, price, decimals }),
        });
      }
    } else {
      let bal: AccountBalances;
      try {
        bal = await readAccountBalances(conn, grant.wallet);
      } catch (e) {
        // An unreadable wallet must never read as an empty one: "empty" is a 100%
        // drawdown and would trip the breaker on an RPC hiccup.
        console.log(`[tick] couldn't read the wallet (${e instanceof Error ? e.message : e}) — holding`);
        await addEvent(agentId, "warn", "couldn't read the wallet this tick — trading + equity paused (fail-closed)");
        return;
      }
      const posRead = readPositions({
        balances: bal,
        tokens: watchTokens,
        prices: market.prices,
        refusals: poolRefusals,
      });
      balances = { lamports: bal.lamports, cashUsdg: bal.cashUsdg };
      positions = posRead.positions;
      missingPrice = posRead.missingPrice;
      unpricedByDesign = posRead.unpricedByDesign;
    }

    // TRANSIENT gap: held, but the price didn't read this tick. A held position we
    // can't price is NOT worth zero — recording it as such books a phantom
    // drawdown that trips the breaker. Hold and retry; the next full-coverage
    // tick resumes on its own.
    if (missingPrice.length) {
      console.log(`[tick] incomplete market coverage — no price for held ${missingPrice.join(",")}; holding (equity + breaker skipped, not a real drawdown)`);
      await addEvent(agentId, "warn", `held ${missingPrice.join(", ")} couldn't be priced this tick — trading + equity paused (fail-closed); this is a data gap, not a loss`);
      return;
    }

    // QUARANTINE. An unpriceable holding is carried at what it COST — a
    // historical fact nobody can push — instead of blinding the whole book.
    //
    // Carrying at cost is NOT a valuation and is labelled as such everywhere it
    // surfaces. It keeps the arithmetic sound so the breaker can go on judging
    // the part of the book it can actually protect. What it cannot do is notice
    // a quarantined token going to zero — which is why the scout BUDGET, not the
    // breaker, is the risk control for this money.
    const quarantine = quarantineOf(
      unpricedByDesign,
      (symbol) => getBasis(agentId, paper ? "paper" : "live", symbol).costUsdg,
      (symbol) => poolRefusals.get(symbol),
    );
    // Publish what the scout ceiling judges against. A token is unpriceable if
    // this tick produced no price for it — which covers both a held position we
    // couldn't value AND a watched token we've never bought, since neither has
    // an entry in the price map. That second case is the one that matters: it's
    // the fresh launch the owner is deciding whether to scout into.
    lastUnpriceable = new Set(watchTokens.filter((t) => !market.prices.has(t.symbol)).map((t) => t.address));
    lastQuarantinedUsdg = quarantine.totalCostUsdg;

    // The book is only genuinely UNKNOWN when a quarantined holding has no
    // recorded cost either — then we know neither what it's worth nor what was
    // paid, and there is no honest number to put in.
    const unknownCost = quarantine.holdings.filter((h) => h.costUsdg === 0n).map((h) => h.symbol);
    const bookIncomplete = unknownCost.length > 0;
    if (unpricedByDesign.length > 0 && !notedUnpriced) {
      notedUnpriced = true; // once per run, not once per tick — this never clears
      const why = unpricedByDesign
        .map((s) => `${s} (${poolRefusals.get(s) ?? "no usable market"})`)
        .join(", ");
      console.log(`[tick] held ${why} — trading continues, valued at cost while held`);
      await addEvent(
        agentId,
        "warn",
        `held ${why} — can't be valued, so it's carried at what it cost. Trading stays OPEN (you can still sell), but the drawdown breaker can't see this position`,
      );
    }
    if (unpricedByDesign.length === 0) notedUnpriced = false;

    const positionsUsdg = positions.reduce((sum, p) => sum + p.valueUsdg, 0n);
    // Equity is the whole book — cash, token value, and quarantined holdings at
    // cost. The cost term is what stops a scout buy from reading as an instant
    // loss: cash left the wallet, so without it equity would drop by the full
    // spend and book a drawdown that never happened.
    const equityUsdg = balances.cashUsdg + positionsUsdg + quarantine.totalCostUsdg;

    // Reconcile LIVE cost basis against the chain. Live fills are booked from the
    // pre-trade quote (we don't parse receipts yet), so the tracked quantity can
    // drift from what actually settled — and a drifted remainder would otherwise
    // sit forever as a phantom position whose cost never comes out. The chain is
    // the truth: a symbol we no longer hold has no basis, full stop.
    if (!paper) {
      // A held-but-unpriceable symbol is absent from `positions` yet very much
      // still owned — closing its basis here would discard the cost of a real
      // position and later report its whole sale proceeds as profit.
      const heldNow = new Set([...positions.map((p) => p.symbol), ...unpricedByDesign, ...missingPrice]);
      for (const symbol of basisSymbols(agentId, "live")) {
        if (heldNow.has(symbol)) continue;
        const stranded = getBasis(agentId, "live", symbol);
        if (stranded.qtyRaw <= 0n) continue;
        setBasis(agentId, "live", symbol, { qtyRaw: 0n, costUsdg: 0n });
        console.log(`[basis] ${symbol} no longer held on-chain — closing stranded basis (${fmt(stranded.costUsdg)} USDG cost)`);
        await addEvent(agentId, "warn", `closed leftover ${symbol} cost basis (${fmt(stranded.costUsdg)} USDG) — position is flat on-chain`);
      }
    }

    const effFeeBps = cfg.perfFeeBps;

    // With an unvaluable holding on the books, equity is UNKNOWN — not lower.
    // Ratcheting the HWM, accruing a performance fee or judging drawdown off a
    // partial total would all be arithmetic pretending to be information.
    // Skipped entirely; strategies below still run, so the position can be sold.
    if (bookIncomplete) {
      console.log(`[account] book incomplete (${unknownCost.join(",")} unpriced AND no cost on record) — equity, HWM, fee and breaker skipped this tick`);
    } else if (paper) {
      // Paper profit accrues NO fees and never touches the persistent agent
      // HWM — mixing paper peaks into real accounting would trip the breaker
      // (or charge fees) against money that never existed. The paper book
      // keeps its own HWM so the drawdown breaker still works in practice.
      const bookRow = await getPaperBook(agentId, cfg.paperStartUsdg);
      if (usdgNum(equityUsdg) > bookRow.hwmUsdg) {
        bookRow.hwmUsdg = usdgNum(equityUsdg);
        await setPaperBook(agentId, bookRow);
      }
      highWaterMarkUsdg = usdg(bookRow.hwmUsdg);
    } else {
      // The first funded observation is COST BASIS, not profit. Seed the HWM to
      // it so the performance fee only ever accrues on gains ABOVE what was put
      // in — otherwise a fresh agent (HWM 0) books its entire initial deposit as
      // "profit" and accrues a fee on the user's own money. Persist it so a
      // restart doesn't re-seed from 0.
      if (highWaterMarkUsdg === 0n && equityUsdg > 0n) {
        highWaterMarkUsdg = equityUsdg;
        await setAgentHwm(agentId, usdgNum(equityUsdg));
      }
      const accrual = accrueAboveHwm(equityUsdg, highWaterMarkUsdg, effFeeBps);
      if (accrual.profitUsdg > 0n) {
        await addFeeAccrual(agentId, {
          profitUsdg: usdgNum(accrual.profitUsdg),
          feeUsdg: usdgNum(accrual.feeUsdg),
          hwmBeforeUsdg: usdgNum(highWaterMarkUsdg),
          hwmAfterUsdg: usdgNum(accrual.newHwmUsdg),
        });
        await setAgentHwm(agentId, usdgNum(accrual.newHwmUsdg));
        if (accrual.feeUsdg > 0n) {
          await addEvent(
            agentId,
            "ok",
            `new high-water mark ${fmt(accrual.newHwmUsdg)} USDG — fee accrued ${fmt(accrual.feeUsdg)} (${effFeeBps / 100}% of ${fmt(accrual.profitUsdg)} profit)`,
          );
        }
      }
      highWaterMarkUsdg = accrual.newHwmUsdg;
    }
    console.log(
      `[account] ${grant.wallet} · sol ${formatUnits(balances.lamports, 9)} · ` +
        `cash ${fmt(balances.cashUsdg)} USDC · ` +
        `positions ${fmt(positionsUsdg)} USDG (${positions.map((p) => p.symbol).join(",") || "none"})`,
    );

    // No equity row while the book is unvaluable: a partial total would read as
    // a real drop on the equity curve and in P&L. A gap is honest; a wrong
    // number is not.
    if (!bookIncomplete) {
      await addEquity(agentId, {
        // Column is still called ethWei in the schema; it carries lamports here.
        ethWei: balances.lamports,
        cashUsdg: usdgNum(balances.cashUsdg),
        vaultUsdg: 0,
        positionsUsdg: usdgNum(positionsUsdg),
      });
    }
    await setPositions(
      agentId,
      positions.map((p) => ({
        symbol: p.symbol,
        token: p.token,
        rawBalance: p.rawBalance,
        // SPL balances carry no scaled-UI multiplier; 1.0 in the schema's fixed point.
        uiMultiplier: 10n ** 18n,
        priceUsd: priceToNumber(p.price),
        priceStale: p.priceStale,
        priceSource: p.priceSource,
        valueUsdg: usdgNum(p.valueUsdg),
      })),
    );

    const holdings = new Map<string, Holding>(
      positions.map((p) => [
        p.symbol,
        {
          token: p.token,
          rawBalance: p.rawBalance,
          valueUsdg: p.valueUsdg,
          priceStale: p.priceStale,
        },
      ]),
    );
    const snap: Snapshot = {
      cashUsdg: balances.cashUsdg,
      holdings,
      prices: market.prices,
      pausedTokens: new Set(),
      staleFeeds: new Set(),
      networkUp,
      // What the wall will still accept today, so strategies size to reality
      // instead of re-proposing oversized intents every tick.
      spendHeadroomUsdg:
        active.limits.dailyUsdg > spentTodayUsdg ? active.limits.dailyUsdg - spentTodayUsdg : 0n,
      perTradeCapUsdg: active.limits.perTradeUsdg,
    };

    lastEquityUsdg = equityUsdg; // for chat-triggered trades between ticks
    lastEquityKnown = !bookIncomplete;
    lastLamports = balances.lamports;
    // Fresh prices → the notifier's price alerts (evaluated off-tick).
    notifierHandle?.publishPrices(market.prices);

    // Discovery rides the tick as a trigger but keeps its OWN interval, so its
    // cadence is independent of how fast the owner trades. Never awaited into
    // the trading path in a way that could stall it — a data provider having a
    // bad minute must not delay a sell.
    void runDiscovery(agentId, conn).catch(() => {});

    // Pause marker (toggled from Telegram/dashboard): keep reading state, but
    // the strategy stops proposing trades until resumed.
    if (isPaused()) return;

    for (const intent of await strategy.tick(snap)) {
      // The LLM strategist already journaled + stamped its survivors; this covers
      // deterministic strategies so every trade still links to a decision.
      await ensureDecision(intent, `strategy:${strategy.name}`);
      // equityUsdg excludes anything we couldn't value, so when the book is
      // incomplete it is a partial sum — say so, or the drawdown rule reads the
      // gap as a loss and rejects every intent including the exit.
      await processIntent(intent, equityUsdg, !bookIncomplete);
    }
  }

  if (selftest) {
    // Full live pipeline, minus the last step. A real Jupiter quote → build →
    // INSPECT → on-chain simulation, then stop. Nothing is ever sent, so this is
    // safe with an unfunded wallet (the simulation will say so, and that is a
    // useful answer too).
    const armed = await syncGrant();
    if (!armed || !active) {
      console.error("[selftest] needs a grant — create an agent wallet in the dashboard first");
      process.exit(1);
    }
    const a = active as ActiveAgent;
    const { dryRunSwap } = await import("./executor");
    const keypair = keypairFromGrant(a.grant);
    console.log(`[selftest] wallet ${a.grant.wallet} — quoting 1 USDC → SOL, inspecting, simulating (nothing is sent)…`);
    const r = await dryRunSwap({
      keypair,
      conn: a.conn,
      jupiter: { apiKey: cfg.jupiterApiKey },
      req: {
        sellMint: CASH.USDC,
        buyMint: CASH.WSOL,
        sellAmountRaw: 1_000_000n,
        slippageBps: cfg.slippageBps,
        maxPriceImpactBps: cfg.maxPriceImpactBps,
      },
    });
    console.log(`[selftest] quote ok · route ${r.quote.route.join(" → ")} · out ${r.quote.outAmount} lamports`);
    console.log("[selftest] transaction inspection: PASSED");
    console.log(
      r.simulationError
        ? `[selftest] on-chain simulation: ${r.simulationError} (expected if the wallet is unfunded)`
        : "[selftest] on-chain simulation: PASSED",
    );
    console.log("[selftest] done — nothing was sent");
    process.exit(0);
  }

  // ── Telegram bridge — independent long-poll loop, never blocks the tick ──
  async function submitChatTrade(side: "buy" | "sell", symbol: string, usdgAmount: number): Promise<string> {
    if (!active) return "no agent armed — sign a grant in the dashboard first.";
    // Before the first tick completes, equity is unknown (0n) and the drawdown
    // check would judge garbage — hold chat trades until the book is read.
    if (lastEquityUsdg === 0n) return "🐎 the band is still saddling up (first tick pending) — try again in a minute.";
    // Resolve against the watch set, not the shipped registry — otherwise a
    // memecoin the owner added, covered by their grant and priced from its pool
    // still came back "unknown symbol" when they asked for it by name.
    const token = watchTokens.find((t) => t.symbol === symbol)?.address;
    if (!token) {
      const known = watchTokens.map((t) => t.symbol).join(", ");
      return `I don't know ${symbol}. I'm watching: ${known || "nothing yet"}. Add it in /settings if you want me trading it.`;
    }
    const router = swapProgramFor(cfg);
    let intent: TradeIntent;
    if (side === "buy") {
      const raw = usdg(usdgAmount);
      intent = { kind: "swap", target: router, sellToken: CASH.USDC as string, buyToken: token, sellAmountRaw: raw, notionalUsdg: raw };
    } else {
      const pos = readPositionRaw(active.agentId, symbol, usdg);
      if (!pos) return `you don't hold any ${symbol}.`;
      const want = usdg(usdgAmount);
      const sellRaw = want < pos.valueUsdg ? (pos.rawBalance * want) / pos.valueUsdg : pos.rawBalance;
      const notional = want < pos.valueUsdg ? want : pos.valueUsdg;
      if (sellRaw === 0n) return `${symbol} amount rounds to zero shares.`;
      intent = { kind: "swap", target: router, sellToken: token, buyToken: CASH.USDC as string, sellAmountRaw: sellRaw, notionalUsdg: notional };
    }
    await ensureDecision(intent, "chat", `owner asked to ${side} ${usdgAmount} USDG ${symbol} in chat`);
    await processIntent(intent, lastEquityUsdg, lastEquityKnown);
    return `🏹 submitted ${side} ${usdgAmount} USDG ${symbol} — watch /trades for the result (it still passes the policy wall).`;
  }

  async function submitChatTransfer(to: string, usdgAmount: number): Promise<string> {
    if (!active) return "no agent armed — sign a grant in the dashboard first.";
    if (lastEquityUsdg === 0n) return "🐎 the band is still saddling up (first tick pending) — try again in a minute.";
    // Worker-side daily transfer budget, on top of the grant's per-trade/daily
    // caps (checkPolicy) and the on-chain transfer amount cap.
    const transferredToday = await getTransferredTodayUsdg(active.agentId);
    if (transferredToday + usdgAmount > cfg.telegramTransferDailyUsdg) {
      return `🧢 that would blow the daily transfer budget (${cfg.telegramTransferDailyUsdg} USDG/day, ${transferredToday.toFixed(2)} already sent today). Raise it in the dashboard if you mean it.`;
    }
    const intent: TradeIntent = {
      kind: "transfer",
      target: CASH.USDC as string,
      recipient: to,
      amountUsdg: usdg(usdgAmount),
    };
    await ensureDecision(intent, "chat", `owner asked to transfer ${usdgAmount} USDG to ${to} in chat`);
    await processIntent(intent, lastEquityUsdg, lastEquityKnown);
    return `📤 transfer submitted — ${usdgAmount} USDG to ${to.slice(0, 6)}…${to.slice(-4)}. Watch /trades for the result (it still passes the policy wall).`;
  }

  const buildStatusContext = () => ({
    name: getName(),
    strategy: strategy.name,
    venue: cfg.swapVenue,
    chainId: active ? active.grant.chainId : null,
    paper: paperActive(),
    paused: isPaused(),
    workerAliveSec: 0, // the worker itself is answering, so it's alive
    grant: active
      ? {
          perTradeUsdg: active.grant.caps.perTradeUsdg,
          dailyUsdg: active.grant.caps.dailyUsdg,
          maxDrawdownPct: active.grant.caps.maxDrawdownPct,
          expiresInDays: Math.max(0, Math.floor((active.grant.expiresAt - Math.floor(Date.now() / 1000)) / 86400)),
        }
      : null,
    telegramMaxActionUsdg: cfg.telegramMaxActionUsdg,
    paperStartUsdg: cfg.paperStartUsdg,
  });

  // One shared persisted-state handle — the poll service and the notifier both
  // write telegram.json; separate copies would lose each other's writes.
  const tgState = createStateRef();

  // Mint the /link code as soon as the worker starts, if a bot token is set —
  // deliberately NOT gated on telegramEnabled. The poll loop used to be the only
  // minter and it returns early when Telegram is switched off, so the dashboard
  // could show a token as "connected" while the code stayed empty, with nothing
  // the user could do about it. Now the code exists the moment warden runs, and
  // it's waiting the instant they flip the toggle on.
  //
  // The WORKER stays the single writer of telegram.json (state.ts documents that
  // invariant): the dashboard only ever reads it. Minting from the web app would
  // add a second cross-process writer and could clobber ownerId — the ownership
  // claim itself. Reported by @Victory-byte (PR #3); fixed on the worker side.
  if (cfg.telegramBotToken) {
    const before = tgState.get().linkCode;
    tgState.set(ensureLinkCode(tgState.get()));
    if (!before && tgState.get().linkCode) {
      console.log(`[telegram] link code ready — send "/link ${tgState.get().linkCode}" to your bot to claim it`);
    }
  }

  startTelegram({
    // Resolve FRESH on every read: /link writes the allowlist to settings.json
    // and the very next message must see it — the tick-refreshed `cfg` snapshot
    // lags up to tickSeconds, which reads as "linked, then not authorized".
    getCfg: () => resolveConfig(),
    stateRef: tgState,
    note: strategyNote,
    buildStatusContext,
    setStrategy: (name) => {
      if ((BUILTIN_STRATEGIES as readonly string[]).includes(name)) return { ok: true };
      if (resolveStrategyFile(name, customStrategiesDir())) return { ok: true };
      return { ok: false, reason: `no builtin and no strategies/${name} file` };
    },
    grantPerTradeUsdg: () => active?.grant.caps.perTradeUsdg,
    grantHasTransfer: () => (active?.grant.withdrawalAddresses?.length ?? 0) > 0,
    submitTrade: submitChatTrade,
    submitTransfer: submitChatTransfer,
    onNameChange: (name) => {
      if (active) void setAgentName(active.agentId, name);
    },
    kill: () => {
      // ARCHIVE, never delete: grant.json holds the only copy of the wallet's
      // secret key, so removing it outright would orphan whatever the wallet holds.
      const r = archiveGrant();
      return r.ok ? { ok: true } : { ok: false, reason: r.reason };
    },
  });

  // The merryman speaks first: trade pings, warnings, price alerts, the daily
  // campfire report — pushed to the owner chat, gated by telegramNotifyEnabled.
  notifierHandle = startNotifier({
    getCfg: () => resolveConfig(), // fresh for the same reason as the poller
    note: strategyNote,
    stateRef: tgState,
    buildStatusContext,
    getAlertInputs: () => ({
      grantExpiresAt: active?.grant.expiresAt ?? null,
      drawdownBps:
        highWaterMarkUsdg > 0n && lastEquityUsdg > 0n
          ? Number(((highWaterMarkUsdg - lastEquityUsdg) * 10_000n) / highWaterMarkUsdg)
          : null,
      breakerBps: active ? active.limits.maxDrawdownBps : null,
      lamports: lastLamports > 0n ? lastLamports : null,
    }),
    getChainId: () => active?.grant.chainId ?? null,
  });

  console.log(
    `warden worker starting — strategy ${strategy.name}, venue ${cfg.swapVenue}, ` +
      `tick ${cfg.tickSeconds}s, settings+grant re-synced every tick` +
      (cfg.telegramEnabled ? ", telegram ON" : ""),
  );
  const runLoop = () => {
    tick()
      .catch((e) => console.error("[tick]", e))
      .finally(() => setTimeout(runLoop, cfg.tickSeconds * 1000));
  };
  runLoop();
}

main().catch((e) => {
  console.error("[worker] fatal:", e);
  process.exit(1);
});
