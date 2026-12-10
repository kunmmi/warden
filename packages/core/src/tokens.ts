/**
 * Token registry — Solana mainnet-beta.
 *
 * A small, curated list of liquid SPL tokens. Every mint below was checked
 * against DexScreener's pair index (symbol match, live price, $75k+ of
 * liquidity) on 2026-10-12. Decimals are the on-chain mint decimals.
 *
 * Nothing on Solana is "issuer-backed" the way tokenised equities were on the
 * chain this project was forked from, and there is no on-chain price feed wired
 * in, so every token is priced from market data (DexScreener / Jupiter) and only
 * when its liquidity clears the owner's floor — see worker/src/venues/prices.ts.
 *
 * Mint addresses are base58 and case-sensitive. Never lowercase them.
 */

import { isSolanaAddress, type Address } from "./address";

export interface Token {
  symbol: string;
  name: string;
  /** SPL mint address. */
  address: Address;
  /** Mint decimals — SOL 9, USDC 6, BONK 5. Never assume 6. */
  decimals: number;
}

/**
 * Kept as an alias so call sites written against the fork's original name keep
 * compiling. New code should say `Token`.
 */
export type StockToken = Token;

/**
 * User-added tokens live in settings, not here — this file is the curated
 * registry and stays that way. A memecoin the owner adds is their choice and
 * their risk, so it is stored with their config and must pass the same liquidity
 * guards as anything else before it is valued.
 */
export interface CustomToken {
  symbol: string;
  address: Address;
  decimals: number;
}

/**
 * Decimals of a PriceQuote.price. USD per whole token as a fixed-point bigint.
 *
 * 12, not 8: BONK is ~$0.0000033, which at 8dp is the integer 330 — a 0.3%
 * rounding error baked into every valuation — and a token at $0.00000001 would
 * round to a price of exactly 1 unit. 12dp keeps seven significant figures for
 * anything down to about a ten-thousandth of a cent.
 */
export const PRICE_DECIMALS = 12;
export const PRICE_SCALE = 10n ** BigInt(PRICE_DECIMALS);

/**
 * A price AND where it came from.
 *
 * A DexScreener pair price, a Jupiter quote and a broker print are not the same
 * evidential quality, and once they are all "just numbers" nothing downstream can
 * tell them apart — so the provenance travels with the price. `source` is
 * REQUIRED, never optional with a default: a field someone forgot to set must not
 * silently read as "trustworthy".
 */
export interface PriceQuote {
  /** USD per whole token at PRICE_DECIMALS fixed-point. */
  price: bigint;
  /** The market data is older than the freshness window. */
  stale: boolean;
  source: "dexscreener" | "jupiter";
  /** Route + depth, so a human can judge the number. */
  detail?: string;
}

/** PriceQuote.price as a plain number, for display and float maths only. */
export function priceToNumber(price: bigint): number {
  return Number(price) / Number(PRICE_SCALE);
}

/** A plain USD number as a PriceQuote.price. Rounds; never throws on tiny values. */
export function priceFromNumber(usd: number): bigint {
  // Above 1e12 dollars per token toFixed() switches to scientific notation, which
  // BigInt cannot parse. No real token costs that much, so it reads as invalid
  // (and an invalid price is refused downstream, never traded on).
  if (!Number.isFinite(usd) || usd <= 0 || usd >= 1e12) return 0n;
  // toFixed avoids float-to-BigInt scientific notation blowups on 3.3e-6.
  const [whole, frac = ""] = usd.toFixed(PRICE_DECIMALS).split(".");
  return BigInt(whole + frac.padEnd(PRICE_DECIMALS, "0").slice(0, PRICE_DECIMALS));
}

/** Reject anything that isn't a plausible SPL entry before it can reach a policy
 * allowlist or a price lookup. Shape only — depth is checked against the market. */
export function isValidCustomToken(t: unknown): t is CustomToken {
  if (!t || typeof t !== "object") return false;
  const c = t as Partial<CustomToken>;
  if (typeof c.symbol !== "string" || !/^[A-Za-z0-9._$-]{1,16}$/.test(c.symbol)) return false;
  if (!isSolanaAddress(c.address)) return false;
  // SPL decimals are a u8; real mints rarely exceed 12.
  if (typeof c.decimals !== "number" || !Number.isInteger(c.decimals) || c.decimals < 0 || c.decimals > 18) {
    return false;
  }
  return true;
}

/**
 * Cash + native legs.
 *
 * USDC (Circle, native on Solana): 6 decimals. Every dollar figure in the
 * worker is a 6dp bigint ("USDG" in the code is just that unit's historical
 * name), so USDC is the one cash token for which raw units and USDG already
 * agree — no scaling.
 *
 * WSOL: wrapped SOL, the SPL form of the native asset. Jupiter wraps and
 * unwraps automatically; the wallet itself holds plain SOL lamports.
 */
export const CASH = {
  USDC: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  WSOL: "So11111111111111111111111111111111111111112",
} as const;

/** Decimals of the cash token (USDC). */
export const CASH_DECIMALS = 6;

/** Decimals of native SOL / WSOL. */
export const SOL_DECIMALS = 9;

/**
 * v0 curated token list: the native asset plus a few of the deepest SPL tokens.
 * Liquidity as of 2026-10-12 ranged from ~$29M (SOL) to ~$78k (PYTH).
 */
export const STOCK_TOKENS: Token[] = [
  { symbol: "SOL", name: "Solana (wrapped)", address: CASH.WSOL, decimals: 9 },
  { symbol: "JUP", name: "Jupiter", address: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", decimals: 6 },
  { symbol: "JTO", name: "Jito", address: "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL", decimals: 9 },
  { symbol: "BONK", name: "Bonk", address: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", decimals: 5 },
  { symbol: "WIF", name: "dogwifhat", address: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", decimals: 6 },
  { symbol: "PYTH", name: "Pyth Network", address: "HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3", decimals: 6 },
];

/**
 * Registry symbols the agent may SELL as well as buy. On Solana there is no
 * per-token approve baked into a signature, so every registry token is
 * tradable both ways; the real exit protection is a live sell-side route quote
 * checked before a buy (worker/src/venues/jupiter.ts, `hasExitRoute`).
 */
export const TRADEABLE_SYMBOLS = STOCK_TOKENS.map((t) => t.symbol);

/**
 * What a FRESH agent buys out of the box — deliberately not the whole registry.
 * Owners widen it themselves in /settings.
 */
export const DEFAULT_BASKET_SYMBOLS = ["SOL"] as const;
