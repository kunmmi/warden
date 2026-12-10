/**
 * Backtest-lite — run a REAL strategy through the REAL policy layer over a
 * price series. Not a market simulator: fills are naive (price × size with a
 * flat cost in bps), there is no depth, no queue, no MEV. What it IS good for:
 * proving a strategy's decision logic and the policy wall behave sanely over
 * time — entries/exits fire when they should, caps bind, the breaker trips.
 *
 * The same steadyBasketTick/weekendGapTick/checkPolicy code that trades real
 * money runs here — no forked logic to drift out of sync.
 */

import { checkPolicy, type AgentLimits, type AgentState, type TradeIntent } from "./policy";
import type { Holding, Snapshot, Strategy } from "./strategies/types";

/** One bar of the input series. Prices in USD (8dp bigint), per symbol. */
export interface Bar {
  tSec: number;
  /** symbol → price; a missing symbol means no feed this bar. */
  prices: Map<string, bigint>;
  /** Symbols whose underlying market is closed at this bar. */
  staleSymbols?: Set<string>;
}

export interface BacktestConfig {
  strategy: Strategy;
  limits: AgentLimits;
  /** symbol → token, the tradable universe (must match the strategy's). */
  legs: ReadonlyMap<string, string>;
  initialCashUsdg: bigint;
  /** Flat execution cost applied to every swap, in bps of notional. */
  executionCostBps?: number;
}

export interface BacktestResult {
  finalEquityUsdg: bigint;
  pnlUsdg: bigint;
  maxDrawdownBps: number;
  equitySeries: { tSec: number; equityUsdg: bigint }[];
  executed: number;
  rejected: { rule: string; count: number }[];
}

const ONE = 10n ** 18n;
const YEAR_SEC = 365n * 86_400n;

/** Backtest quantities are normalised to 18dp; prices are PRICE_DECIMALS (12dp). */
const QTY_PRICE_DENOM = 10n ** 24n; // 10^18 (qty) × 10^12 (price) / 10^6 (USDG)

/** shares(18dp) valued at price → USDG 6dp. */
function valueUsdg(shares: bigint, price: bigint): bigint {
  return (shares * price) / QTY_PRICE_DENOM;
}

/** USDG 6dp → shares(18dp) at price. */
function sharesFor(usdg: bigint, price: bigint): bigint {
  return price > 0n ? (usdg * QTY_PRICE_DENOM) / price : 0n;
}

export async function runBacktest(cfg: BacktestConfig, bars: readonly Bar[]): Promise<BacktestResult> {
  const costBps = BigInt(cfg.executionCostBps ?? 30);
  const tokenToSymbol = new Map([...cfg.legs.entries()].map(([s, t]) => [t, s]));

  let cash = cfg.initialCashUsdg;
  const shares = new Map<string, bigint>(); // symbol → raw 18dp
  let hwm = 0n;
  // The daily caps are a ROLLING 24h budget in production, so the harness has to
  // roll them too. Without this, a multi-day run spends the whole budget on day 1
  // and then rejects every later bar with `daily-cap` — which reads as "the policy
  // wall blocked 1,020 trades" when it is really the harness never letting the day
  // turn over. Reset both counters when a bar crosses into a new 24h window.
  let spentToday = 0n;
  let ops = 0;
  let dayIndex: number | null = null;
  let peak = 0n;
  let maxDrawdownBps = 0;
  let executed = 0;
  const rejectCounts = new Map<string, number>();
  const equitySeries: { tSec: number; equityUsdg: bigint }[] = [];

  for (const bar of bars) {
    // New day → the daily spend/ops budget refills, exactly as it does live.
    const barDay = Math.floor(bar.tSec / 86_400);
    if (dayIndex === null || barDay !== dayIndex) {
      dayIndex = barDay;
      spentToday = 0n;
      ops = 0;
    }

    const stale = bar.staleSymbols ?? new Set<string>();
    const holdings = new Map<string, Holding>();
    let positionsUsdg = 0n;
    for (const [symbol, raw] of shares) {
      if (raw === 0n) continue;
      const price = bar.prices.get(symbol) ?? 0n;
      const v = valueUsdg(raw, price);
      positionsUsdg += v;
      holdings.set(symbol, {
        token: cfg.legs.get(symbol)!,
        rawBalance: raw,
        valueUsdg: v,
        priceStale: stale.has(symbol),
      });
    }

    const equity = cash + positionsUsdg;
    hwm = equity > hwm ? equity : hwm;
    peak = equity > peak ? equity : peak;
    if (peak > 0n && equity < peak) {
      const dd = Number(((peak - equity) * 10_000n) / peak);
      if (dd > maxDrawdownBps) maxDrawdownBps = dd;
    }
    equitySeries.push({ tSec: bar.tSec, equityUsdg: equity });

    const snap: Snapshot = {
      cashUsdg: cash,
      holdings,
      prices: new Map(
        // Historical bars are replayed market data; label them as such rather than
        // presenting them as something fresher.
        [...bar.prices.entries()].map(([s, p]) => [
          s,
          { price: p, stale: stale.has(s), source: "dexscreener" as const },
        ]),
      ),
      pausedTokens: new Set(),
      staleFeeds: stale,
      networkUp: true,
      spendHeadroomUsdg:
        cfg.limits.dailyUsdg > spentToday ? cfg.limits.dailyUsdg - spentToday : 0n,
      perTradeCapUsdg: cfg.limits.perTradeUsdg,
    };

    const intents = await cfg.strategy.tick(snap);
    for (const intent of intents) {
      const state: AgentState = {
        spentTodayUsdg: spentToday,
        opsToday: ops,
        highWaterMarkUsdg: hwm,
        equityUsdg: equity,
        nowSec: bar.tSec,
      };
      const verdict = checkPolicy(intent, cfg.limits, state);
      if (!verdict.ok) {
        rejectCounts.set(verdict.rule, (rejectCounts.get(verdict.rule) ?? 0) + 1);
        continue;
      }
      applyFill(intent);
      ops += 1;
      executed += 1;
      spentToday += intent.kind === "swap" ? intent.notionalUsdg : intent.amountUsdg;
    }

    function applyFill(intent: TradeIntent) {
      if (intent.kind !== "swap") {
        // Transfers are counted (above), never filled: inventing a fill model for
        // money leaving the wallet would be fiction.
        return;
      }
      const buySymbol = tokenToSymbol.get(intent.buyToken);
      const sellSymbol = tokenToSymbol.get(intent.sellToken);
      if (buySymbol) {
        // USDG → stock
        const price = bar.prices.get(buySymbol);
        if (!price || price === 0n || intent.sellAmountRaw > cash) return;
        const spend = intent.sellAmountRaw;
        const afterCost = (spend * (10_000n - costBps)) / 10_000n;
        cash -= spend;
        shares.set(buySymbol, (shares.get(buySymbol) ?? 0n) + sharesFor(afterCost, price));
      } else if (sellSymbol) {
        // stock → USDG
        const price = bar.prices.get(sellSymbol);
        const held = shares.get(sellSymbol) ?? 0n;
        if (!price || price === 0n || held === 0n) return;
        const raw = intent.sellAmountRaw > held ? held : intent.sellAmountRaw;
        const gross = valueUsdg(raw, price);
        cash += (gross * (10_000n - costBps)) / 10_000n;
        shares.set(sellSymbol, held - raw);
      }
    }
  }

  const last = equitySeries[equitySeries.length - 1];
  const finalEquity = last ? last.equityUsdg : cfg.initialCashUsdg;
  return {
    finalEquityUsdg: finalEquity,
    pnlUsdg: finalEquity - cfg.initialCashUsdg,
    maxDrawdownBps,
    equitySeries,
    executed,
    rejected: [...rejectCounts.entries()].map(([rule, count]) => ({ rule, count })),
  };
}

export { ONE };
