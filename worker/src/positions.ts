/**
 * Position accounting: turn raw wallet balances and market prices into valued
 * holdings.
 *
 * Solana SPL balances never rebase and have no scaled-UI-amount layer, so a
 * position's value is simply
 *
 *     USDG (6dp) = rawBalance / 10^decimals × priceUsd × 1e6
 *
 * done as ONE bigint division so precision is lost exactly once. `decimals` is
 * per token (SOL 9, USDC 6, BONK 5) — assuming a fixed value here would misvalue
 * a position by orders of magnitude, and equity feeds the drawdown breaker.
 */

import {
  CASH,
  CASH_DECIMALS,
  PRICE_DECIMALS,
  type PriceQuote,
  type Token,
} from "../../packages/core/src/index";
import { tradableSolLamports, type AccountBalances } from "./solana";

/** One valued holding. */
export interface Position {
  symbol: string;
  token: string;
  /** Raw balance in the token's own decimals — what a swap's sell amount is denominated in. */
  rawBalance: bigint;
  decimals: number;
  /** USD price at PRICE_DECIMALS fixed-point. */
  price: bigint;
  /** The market data is older than the freshness window; value is a best estimate. */
  priceStale: boolean;
  /** Where the price came from — a weaker claim than "a feed said so", and every surface should say so. */
  priceSource: PriceQuote["source"];
  /** Value in USDG units (6dp). */
  valueUsdg: bigint;
}

/** rawBalance × price → USDG (6dp). Single division. */
export function positionValueUsdg(args: { rawBalance: bigint; price: bigint; decimals: number }): bigint {
  // raw / 10^decimals × price / 10^PRICE_DECIMALS × 10^CASH_DECIMALS
  const exp = args.decimals + PRICE_DECIMALS - CASH_DECIMALS;
  return (args.rawBalance * args.price) / 10n ** BigInt(exp);
}

export interface PositionsRead {
  positions: Position[];
  /**
   * Held but unvaluable THIS READ, for a transient reason — the price fetch
   * failed. Valuing these at zero would crater equity and can trip the drawdown
   * breaker on a network hiccup, so the caller treats the snapshot as
   * incomplete and retries. TRANSIENT by definition.
   */
  missingPrice: string[];
  /**
   * Held, but the market REFUSED to price it (too shallow, sources disagree, no
   * market). That does not recover on its own, so waiting on it would freeze the
   * tick forever — no equity, no breaker, and no way to sell out. The caller must
   * not value these, but must not stall because of them either (see quarantine.ts).
   */
  unpricedByDesign: string[];
}

/**
 * Value what the wallet holds. Pure — balances and prices are inputs.
 *
 * SOL is special: the wallet holds native lamports, not the wSOL token, and only
 * the amount above the fee reserve counts as a tradable position. The reserve is
 * real money but is gas, not exposure, so it is excluded from both the position
 * and what the agent may sell.
 */
export function readPositions(args: {
  balances: AccountBalances;
  tokens: readonly Token[];
  prices: ReadonlyMap<string, PriceQuote>;
  refusals: ReadonlyMap<string, string>;
  /** True when the whole price fetch failed, so nothing can be said about any token. */
  pricesFailed?: boolean;
}): PositionsRead {
  const positions: Position[] = [];
  const missingPrice: string[] = [];
  const unpricedByDesign: string[] = [];

  for (const t of args.tokens) {
    if (t.address === CASH.USDC) continue; // cash is not a position
    const rawBalance =
      t.address === CASH.WSOL ? tradableSolLamports(args.balances) : (args.balances.tokens.get(t.address) ?? 0n);
    if (rawBalance === 0n) continue; // genuinely not held

    const price = args.prices.get(t.symbol);
    if (!price || price.price <= 0n) {
      if (args.pricesFailed || !args.refusals.has(t.symbol)) missingPrice.push(t.symbol);
      else unpricedByDesign.push(t.symbol);
      continue;
    }
    positions.push({
      symbol: t.symbol,
      token: t.address,
      rawBalance,
      decimals: t.decimals,
      price: price.price,
      priceStale: price.stale,
      priceSource: price.source,
      valueUsdg: positionValueUsdg({ rawBalance, price: price.price, decimals: t.decimals }),
    });
  }
  return { positions, missingPrice, unpricedByDesign };
}
