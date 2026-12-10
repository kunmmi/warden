/**
 * Pure display helpers shared by the dashboard components and API routes.
 * No React, no Node, no `@/` aliases — worker/src/web-format.test.ts imports
 * this file directly.
 *
 * Every amount here carries its OWN decimals (USDC 6, SOL 9, BONK 5…). Nothing
 * may assume 18: that was the EVM stock-token convention and is wrong for every
 * mint on Solana.
 */

import {
  CASH,
  CASH_DECIMALS,
  SOL_DECIMALS,
  STOCK_TOKENS,
  type CustomToken,
} from "../../../packages/core/src/index";

/** first4…last4 — base58 addresses are case-sensitive, so this never changes case. */
export function shortAddr(a: string, n = 4): string {
  return a.length <= n * 2 + 1 ? a : `${a.slice(0, n)}…${a.slice(-n)}`;
}

/** Exact bigint → decimal string (no float round-trip). `formatRaw(1_500_000n, 6)` → "1.5". */
export function formatRaw(raw: bigint, decimals: number): string {
  const neg = raw < 0n;
  const abs = neg ? -raw : raw;
  if (decimals <= 0) return `${neg ? "-" : ""}${abs}`;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  const frac = (abs % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole}${frac ? "." + frac : ""}`;
}

/** Parse a raw-unit string (as stored in SQLite / sent as JSON) — null when it isn't an integer. */
export function parseRaw(s: unknown): bigint | null {
  if (typeof s === "bigint") return s;
  if (typeof s !== "string" || !/^-?\d+$/.test(s.trim())) return null;
  return BigInt(s.trim());
}

/** Raw units → a plain number for display. Goes through the exact decimal string first. */
export function rawToNumber(raw: bigint | string | null | undefined, decimals: number): number {
  const v = parseRaw(raw);
  return v === null ? 0 : Number(formatRaw(v, decimals));
}

export const lamportsToSol = (lamports: bigint | string | null | undefined): number =>
  rawToNumber(lamports, SOL_DECIMALS);

export const usdcToNumber = (raw: bigint | string | null | undefined): number => rawToNumber(raw, CASH_DECIMALS);

/** mint → { symbol, decimals } for cash, the registry and the owner's custom tokens. */
export function tokenBook(custom: readonly CustomToken[] = []): Map<string, { symbol: string; decimals: number }> {
  const m = new Map<string, { symbol: string; decimals: number }>();
  m.set(CASH.USDC, { symbol: "USDC", decimals: CASH_DECIMALS });
  for (const t of STOCK_TOKENS) m.set(t.address, { symbol: t.symbol, decimals: t.decimals });
  for (const t of custom) if (!m.has(t.address)) m.set(t.address, { symbol: t.symbol, decimals: t.decimals });
  return m;
}

/** symbol → decimals for the registry and custom tokens (positions are keyed by symbol). */
export function decimalsBySymbol(custom: readonly CustomToken[] = []): Map<string, number> {
  const m = new Map<string, number>();
  for (const t of STOCK_TOKENS) m.set(t.symbol, t.decimals);
  for (const t of custom) if (!m.has(t.symbol)) m.set(t.symbol, t.decimals);
  return m;
}

/** Compact USD price: more digits the smaller it is, so BONK doesn't read as $0.00. */
export function fmtUsdPrice(p: number | null | undefined): string {
  if (p === null || p === undefined || !Number.isFinite(p)) return "—";
  if (p >= 1000) return p.toLocaleString("en-US", { maximumFractionDigits: 0 });
  if (p >= 1) return p.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (p >= 0.01) return p.toFixed(4);
  // Four significant figures for sub-cent prices (0.000003345).
  return p.toPrecision(4);
}

/** Token quantity with sensible precision: whole-ish for big counts, 4–6dp for small. */
export function fmtQty(n: number): string {
  if (!Number.isFinite(n)) return "—";
  if (n >= 1000) return n.toLocaleString("en-US", { maximumFractionDigits: 0 });
  if (n >= 1) return n.toFixed(4);
  return n.toPrecision(4);
}
