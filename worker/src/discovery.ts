/**
 * Discovery — telling the owner a token exists, and nothing more than that.
 *
 * Source: DexScreener's latest token profiles for Solana, then its pair index
 * for depth and FDV. Public, keyless.
 *
 * WHAT THIS IS EXPLICITLY NOT. It does not add tokens, widen a cap, or produce a
 * trade. This module only ever REPORTS and records what it found.
 *
 * The `trencher` strategy can act on those records — but only when the owner has
 * selected it, and only for a token they added. So the sequence stays
 * owner → wall → agent, never feed → agent. A discovery feed that could open
 * positions BY ITSELF would be a feed that decides what to buy, which is the one
 * thing the permission model exists to prevent. Recording a candidate is not
 * deciding to hold it.
 *
 * Every failure degrades to an empty list rather than throwing: this runs beside
 * a trading loop, and a data provider having a bad minute must never interrupt
 * an agent that might need to sell.
 */

import type { Connection } from "@solana/web3.js";
import { PublicKey } from "@solana/web3.js";
import {
  ENDPOINTS,
  PRICE_SCALE,
  isSolanaAddress,
  priceFromNumber,
  type Address,
  type Token,
} from "../../packages/core/src/index";
import type { FetchLike } from "./venues/prices";

/** A token worth telling the owner about, with enough context to judge it. */
export interface Discovery {
  token: Address;
  symbol: string;
  decimals: number;
  /** Unix seconds the pair was created; 0 when unknown. */
  createdAt: number;
  /** Depth of the deepest pool in USDG units (6dp), null when it has no market. */
  liquidityUsdg: bigint | null;
  /** Would this clear the owner's own depth guard today? */
  priceable: boolean;
  /** When it wouldn't, the guard's own words. */
  reason?: string;
  /** USD price (PRICE_DECIMALS fixed-point), null when unknown. */
  price: bigint | null;
  /** Fully diluted value in USD. FDV, not market cap — it is what gates spending. */
  fdvUsd: number | null;
}

export interface DiscoveryDeps {
  conn: Pick<Connection, "getParsedAccountInfo">;
  guard: { minLiquidityUsdg: bigint };
  /** Addresses already reported — the caller persists these across restarts. */
  seen: ReadonlySet<string>;
  /** Tokens already configured; no point announcing what the owner has. */
  known: readonly Token[];
  limit?: number;
  fetchImpl?: FetchLike;
}

interface DexPair {
  baseToken?: { address?: string; symbol?: string };
  priceUsd?: string;
  liquidity?: { usd?: number };
  fdv?: number;
  pairCreatedAt?: number;
}

async function getJson(fetchImpl: FetchLike, url: string): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8_000);
  try {
    const res = await fetchImpl(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/** Mint decimals from the chain itself — never from the indexer. Null when unreadable. */
async function readMintDecimals(conn: DiscoveryDeps["conn"], mint: Address): Promise<number | null> {
  try {
    const info = await conn.getParsedAccountInfo(new PublicKey(mint));
    const d = (info.value?.data as { parsed?: { info?: { decimals?: number } } } | undefined)?.parsed?.info?.decimals;
    return typeof d === "number" && Number.isInteger(d) && d >= 0 && d <= 18 ? d : null;
  } catch {
    return null;
  }
}

export async function discoverTokens(deps: DiscoveryDeps): Promise<Discovery[]> {
  const fetchImpl = deps.fetchImpl ?? (fetch as unknown as FetchLike);
  const limit = deps.limit ?? 15;

  let candidates: Address[];
  try {
    const profiles = (await getJson(fetchImpl, `${ENDPOINTS.dexScreenerApi}/token-profiles/latest/v1`)) as {
      chainId?: string;
      tokenAddress?: string;
    }[];
    const known = new Set(deps.known.map((t) => t.address));
    const picked = new Set<Address>();
    for (const p of Array.isArray(profiles) ? profiles : []) {
      if (p.chainId !== "solana" || !isSolanaAddress(p.tokenAddress)) continue;
      if (deps.seen.has(p.tokenAddress) || known.has(p.tokenAddress)) continue;
      picked.add(p.tokenAddress);
      if (picked.size >= limit) break;
    }
    candidates = [...picked];
  } catch {
    return [];
  }
  if (candidates.length === 0) return [];

  let pairs: DexPair[] = [];
  try {
    pairs = (await getJson(fetchImpl, `${ENDPOINTS.dexScreenerApi}/tokens/v1/solana/${candidates.join(",")}`)) as DexPair[];
    if (!Array.isArray(pairs)) pairs = [];
  } catch {
    pairs = [];
  }

  // Deepest pair per mint.
  const best = new Map<string, DexPair>();
  for (const p of pairs) {
    const mint = p.baseToken?.address;
    if (!mint) continue;
    const prev = best.get(mint);
    if (!prev || (p.liquidity?.usd ?? 0) > (prev.liquidity?.usd ?? 0)) best.set(mint, p);
  }

  const out: Discovery[] = [];
  for (const token of candidates) {
    const p = best.get(token);
    const decimals = (await readMintDecimals(deps.conn, token)) ?? 6;
    const symbol = sanitizeSymbol(p?.baseToken?.symbol ?? `${token.slice(0, 6)}…`);
    if (!p) {
      out.push({ token, symbol, decimals, createdAt: 0, liquidityUsdg: null, priceable: false, reason: "no market yet", price: null, fdvUsd: null });
      continue;
    }
    const liqUsd = p.liquidity?.usd ?? 0;
    const liquidityUsdg = BigInt(Math.round(liqUsd * 1e6));
    const priceable = liquidityUsdg >= deps.guard.minLiquidityUsdg;
    const price = Number(p.priceUsd) > 0 ? priceFromNumber(Number(p.priceUsd)) : null;
    out.push({
      token,
      symbol,
      decimals,
      createdAt: p.pairCreatedAt ? Math.floor(p.pairCreatedAt / 1000) : 0,
      liquidityUsdg,
      priceable,
      reason: priceable ? undefined : `only $${Math.round(liqUsd).toLocaleString("en-US")} of depth`,
      // FDV and price only from a pool that PASSED the depth guard. An unguarded
      // number would be a valuation anyone could move, and this one gates spending.
      price: priceable ? price : null,
      fdvUsd: priceable && typeof p.fdv === "number" ? p.fdv : null,
    });
  }
  void PRICE_SCALE;
  return out;
}

/**
 * A token's own symbol is attacker-chosen and ends up in a Telegram message and
 * an event line. Strip anything that could pass for markup or a separator, and
 * cap the length — the same reasoning as the memory sanitizers.
 */
export function sanitizeSymbol(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9._-]/g, "").slice(0, 16);
  return cleaned.length > 0 ? cleaned : "?";
}

/** The owner-facing line. Says what it is, and what it would still take to trade it. */
export function describeDiscovery(d: Discovery): string {
  const depth =
    d.liquidityUsdg === null
      ? "depth unknown"
      : `$${(Number(d.liquidityUsdg) / 1e6).toLocaleString(undefined, { maximumFractionDigits: 0 })} deep`;
  const fdv = d.fdvUsd === null ? "" : ` · FDV ${Math.round(d.fdvUsd).toLocaleString()}`;
  const verdict = d.priceable
    ? "deep enough for me to price"
    : `I can't price it yet — ${d.reason ?? "guards refused it"}`;
  return `🌱 new token: ${d.symbol} (${d.token.slice(0, 6)}…${d.token.slice(-4)}) · ${depth}${fdv} · ${verdict}`;
}
