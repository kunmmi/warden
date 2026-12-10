/**
 * Market prices for the tick loop — DexScreener primary, Jupiter as a
 * cross-check.
 *
 * WHY TWO SOURCES. Equity, P&L, the performance fee and the drawdown breaker all
 * read these numbers, so a price one actor can move is a lever on all of them.
 * A thin pool is exactly that. Two independent indexers agreeing is not proof,
 * but a wide disagreement is a strong signal one of them is looking at something
 * manipulated or stale, and we refuse to value the token rather than guess.
 *
 * REFUSAL, NOT FALLBACK. A token that fails a guard is reported in `refusals`
 * with a reason, never silently priced from the other source. The caller treats
 * it as "held but unpriceable" (see positions.ts / quarantine.ts).
 */

import {
  ENDPOINTS,
  priceFromNumber,
  type PriceQuote,
  type Token,
} from "../../../packages/core/src/index";

export type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

export interface PriceGuards {
  /** Refuse a token whose deepest pool holds less than this much USD. */
  minLiquidityUsd: number;
  /** Refuse when DexScreener and Jupiter disagree by more than this (bps). */
  maxDivergenceBps: number;
}

export interface MarketPrices {
  /** Accepted quotes, keyed by token symbol. */
  prices: Map<string, PriceQuote>;
  /** Symbol → why it was NOT valued (thin liquidity, divergence, no market). */
  refusals: Map<string, string>;
  /** Symbol → deepest-pool liquidity in USD, for tokens that have a market. */
  liquidityUsd: Map<string, number>;
  /** True when the whole fetch failed — nothing is known, distinct from "refused". */
  failed: boolean;
}

interface DexPair {
  baseToken?: { address?: string; symbol?: string };
  priceUsd?: string;
  liquidity?: { usd?: number };
  dexId?: string;
}

const TIMEOUT_MS = 8_000;

async function getJson(fetchImpl: FetchLike, url: string): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/** Highest-liquidity pair per BASE mint. A pair where the token is only the quote side is ignored. */
export function bestPairByMint(pairs: unknown): Map<string, { price: number; liquidityUsd: number; dex: string }> {
  const out = new Map<string, { price: number; liquidityUsd: number; dex: string }>();
  if (!Array.isArray(pairs)) return out;
  for (const p of pairs as DexPair[]) {
    const mint = p.baseToken?.address;
    const price = Number(p.priceUsd);
    const liq = p.liquidity?.usd ?? 0;
    if (!mint || !Number.isFinite(price) || price <= 0) continue;
    const prev = out.get(mint);
    if (!prev || liq > prev.liquidityUsd) out.set(mint, { price, liquidityUsd: liq, dex: p.dexId ?? "?" });
  }
  return out;
}

/** Jupiter price API v3: `{ [mint]: { usdPrice } }`. */
export function parseJupiterPrices(body: unknown): Map<string, number> {
  const out = new Map<string, number>();
  if (!body || typeof body !== "object") return out;
  for (const [mint, v] of Object.entries(body as Record<string, { usdPrice?: number }>)) {
    if (typeof v?.usdPrice === "number" && v.usdPrice > 0) out.set(mint, v.usdPrice);
  }
  return out;
}

export function divergenceBps(a: number, b: number): number {
  const mid = (a + b) / 2;
  return mid > 0 ? Math.round((Math.abs(a - b) / mid) * 10_000) : Infinity;
}

export async function readMarketPrices(
  tokens: readonly Token[],
  guards: PriceGuards,
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
): Promise<MarketPrices> {
  const result: MarketPrices = { prices: new Map(), refusals: new Map(), liquidityUsd: new Map(), failed: false };
  if (tokens.length === 0) return result;

  const mints = [...new Set(tokens.map((t) => t.address))];
  // DexScreener accepts up to 30 addresses per call.
  const dexUrls: string[] = [];
  for (let i = 0; i < mints.length; i += 30) {
    dexUrls.push(`${ENDPOINTS.dexScreenerApi}/tokens/v1/solana/${mints.slice(i, i + 30).join(",")}`);
  }

  let dex: Map<string, { price: number; liquidityUsd: number; dex: string }>;
  try {
    const bodies = await Promise.all(dexUrls.map((u) => getJson(fetchImpl, u)));
    dex = new Map();
    for (const b of bodies) for (const [k, v] of bestPairByMint(b)) dex.set(k, v);
  } catch {
    // Total outage: report failure so the caller fails CLOSED (skips the tick's
    // equity/breaker) instead of reading "no prices" as "everything is worth 0".
    result.failed = true;
    return result;
  }

  // Jupiter is a cross-check only — losing it never blocks valuation, it just
  // means one fewer independent opinion.
  let jup = new Map<string, number>();
  try {
    jup = parseJupiterPrices(await getJson(fetchImpl, `https://lite-api.jup.ag/price/v3?ids=${mints.join(",")}`));
  } catch {
    /* cross-check unavailable */
  }

  for (const t of tokens) {
    const d = dex.get(t.address);
    if (!d) {
      result.refusals.set(t.symbol, "no market found on DexScreener");
      continue;
    }
    result.liquidityUsd.set(t.symbol, d.liquidityUsd);
    if (d.liquidityUsd < guards.minLiquidityUsd) {
      result.refusals.set(
        t.symbol,
        `pool depth $${Math.round(d.liquidityUsd).toLocaleString("en-US")} is under the $${guards.minLiquidityUsd.toLocaleString("en-US")} floor`,
      );
      continue;
    }
    const j = jup.get(t.address);
    if (j !== undefined) {
      const bps = divergenceBps(d.price, j);
      if (bps > guards.maxDivergenceBps) {
        result.refusals.set(t.symbol, `price sources disagree by ${bps}bps (max ${guards.maxDivergenceBps})`);
        continue;
      }
    }
    const price = priceFromNumber(d.price);
    if (price <= 0n) {
      result.refusals.set(t.symbol, "price rounds to zero");
      continue;
    }
    result.prices.set(t.symbol, {
      price,
      stale: false,
      source: "dexscreener",
      detail: `${d.dex} · $${Math.round(d.liquidityUsd).toLocaleString("en-US")} deep${j === undefined ? " · uncrossed" : ""}`,
    });
  }
  return result;
}
