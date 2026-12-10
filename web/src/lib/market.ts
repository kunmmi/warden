/**
 * Market data layer — server-side only.
 *
 * Prices come from the SAME reader the worker's tick loop uses
 * (worker/src/venues/prices.ts): DexScreener's deepest pool as the primary
 * source, cross-checked against Jupiter, with a liquidity floor and a divergence
 * guard. A token that fails a guard is REFUSED with a reason — never silently
 * priced from the other source — and the table says so ("thin pool") instead of
 * showing a number nobody should act on.
 *
 * Covers the curated registry plus the owner's custom tokens, using the owner's
 * minPoolLiquidityUsdg / maxPriceDivergenceBps. Prices are cluster-independent
 * market data (mainnet liquidity), regardless of which cluster the agent's own
 * wallet is on.
 *
 * Volume and holder counts have no source wired in, so they stay null and the
 * table renders "—" rather than inventing them.
 */

import {
  SETTINGS_DEFAULTS,
  STOCK_TOKENS,
  isValidCustomToken,
  priceToNumber,
  type Token,
} from "@warden/core";
import { readSettingsFile } from "@/lib/server-settings";
import { readMarketPrices } from "../../../worker/src/venues/prices";

export interface MarketToken {
  symbol: string;
  name: string;
  /** Curated registry token, or one the owner added in settings. */
  kind: "registry" | "custom";
  /** SPL mint (base58, case-sensitive). */
  address: string;
  decimals: number;
  logo: string | null;
  priceUsd: number | null;
  /** Unix seconds the price was read; null when there is no price. */
  priceUpdatedAt: number | null;
  /** Where the accepted price came from — null when refused. */
  source: "dexscreener" | "jupiter" | null;
  /** Route + depth, e.g. "raydium · $29,000,000 deep". */
  detail: string | null;
  /** Deepest-pool liquidity in USD, when a market was found at all. */
  liquidityUsd: number | null;
  volume24hUsd: number | null;
  holders: number | null;
  /** Why this token has no price right now — set only when refused, never fabricated. */
  refusedReason: string | null;
}

export interface MarketData {
  fetchedAt: number;
  /** The whole fetch failed (network / DexScreener down) — nothing is known. */
  failed: boolean;
  minLiquidityUsd: number;
  tokens: MarketToken[];
}

// A short cache: the table polls every 30s and the demo band shares it.
let cache: { at: number; data: MarketData } | null = null;
const TTL_MS = 15_000;

export async function fetchMarket(): Promise<MarketData> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.data;

  const nowSec = Math.floor(Date.now() / 1000);
  const settings = await readSettingsFile();
  const minLiquidityUsd = settings.minPoolLiquidityUsdg ?? SETTINGS_DEFAULTS.minPoolLiquidityUsdg;
  const maxDivergenceBps = settings.maxPriceDivergenceBps ?? SETTINGS_DEFAULTS.maxPriceDivergenceBps;

  const registry = new Set(STOCK_TOKENS.map((t) => t.address));
  const custom = (settings.customTokens ?? []).filter(isValidCustomToken).filter((t) => !registry.has(t.address));
  const universe: (Token & { kind: MarketToken["kind"] })[] = [
    ...STOCK_TOKENS.map((t) => ({ ...t, kind: "registry" as const })),
    ...custom.map((t) => ({ symbol: t.symbol, name: t.symbol, address: t.address, decimals: t.decimals, kind: "custom" as const })),
  ];

  const market = await readMarketPrices(universe, { minLiquidityUsd, maxDivergenceBps });

  const tokens: MarketToken[] = universe.map((t) => {
    const quote = market.prices.get(t.symbol);
    const liq = market.liquidityUsd.get(t.symbol);
    const refused = market.refusals.get(t.symbol);
    return {
      symbol: t.symbol,
      name: t.name,
      kind: t.kind,
      address: t.address,
      decimals: t.decimals,
      logo: null,
      priceUsd: quote ? priceToNumber(quote.price) : null,
      priceUpdatedAt: quote ? nowSec : null,
      source: quote ? quote.source : null,
      detail: quote?.detail ?? null,
      liquidityUsd: liq ?? null,
      volume24hUsd: null,
      holders: null,
      refusedReason: quote ? null : (refused ?? (market.failed ? "price sources unreachable" : null)),
    };
  });

  const data: MarketData = { fetchedAt: nowSec, failed: market.failed, minLiquidityUsd, tokens };
  cache = { at: Date.now(), data };
  return data;
}
