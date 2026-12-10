/**
 * Strategy contract: a strategy is a pure function from a market/account
 * snapshot to a list of typed intents. It NEVER executes anything, never
 * holds state the snapshot can't reconstruct, and never talks to a model —
 * the runner pushes every intent through checkPolicy → simulate → execute.
 */

import type { PriceQuote } from "../../../packages/core/src/index";
import type { TradeIntent } from "../policy";

/** One current holding, as the strategy sees it. */
export interface Holding {
  token: string;
  /** Raw SPL balance in the token's own decimals. */
  rawBalance: bigint;
  /** USDG value (6dp). */
  valueUsdg: bigint;
  /** The holding's price data is stale right now. */
  priceStale: boolean;
}

export interface Snapshot {
  cashUsdg: bigint;
  /** Current holdings by symbol. */
  holdings: Map<string, Holding>;
  /**
   * Latest USD prices by symbol (PRICE_DECIMALS fixed-point), stale prices
   * flagged not hidden. Every price here already passed the depth and
   * cross-source divergence guards (worker/src/venues/prices.ts).
   */
  prices: Map<string, PriceQuote>;
  /** Token mints a strategy must not trade. Empty today; reserved for freeze-authority checks. */
  pausedTokens: Set<string>;
  /** Symbols whose price data is stale — no reference price, so don't trade them. */
  staleFeeds: Set<string>;
  /** False when the RPC or price feed is unhealthy — strategies should stand down. */
  networkUp: boolean;
  /**
   * USDG (6dp) still spendable today: the grant's daily cap minus what's already
   * gone. Zero means the budget is used up.
   *
   * Strategies should SIZE to this instead of proposing what they wish for. The
   * wall still rejects anything over — this just stops a strategy re-proposing an
   * oversized intent every tick forever, which fills the ledger with rejections
   * and stalls the position. It is a hint for sizing, never a permission: the
   * proposer shrinks itself; checkPolicy remains the wall.
   */
  spendHeadroomUsdg: bigint;
  /** The grant's per-trade cap (6dp) — the ceiling for a single swap. */
  perTradeCapUsdg: bigint;
}

export interface Strategy {
  name: string;
  /** Async allowed: the LLM strategist awaits a model at decision windows. */
  tick(snap: Snapshot): TradeIntent[] | Promise<TradeIntent[]>;
}
