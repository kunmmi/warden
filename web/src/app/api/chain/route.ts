/**
 * Solana chain stats for the topbar and statusbar, fetched SERVER-SIDE.
 *
 * The browser never talks to the RPC itself: the owner's RPC url
 * (settings.rpcMainnet / rpcDevnet) usually embeds a provider API key, and a url
 * the page fetched directly would leak it. This route reads the configured RPC,
 * asks it three cheap questions, and returns only the answers.
 */

import { NextResponse } from "next/server";
import { readGrantFile, readHeartbeat, readSettingsFile } from "@/lib/server-settings";
import { SETTINGS_DEFAULTS, SOLANA_DEVNET, SOLANA_MAINNET, chainForId } from "@warden/core";
import { rpcUrlFor } from "../../../../../worker/src/solana";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export interface ChainInfo {
  /** The RPC answered getSlot. */
  ok: boolean;
  /** getHealth said "ok" (the node is caught up). null = unknown. */
  healthy: boolean | null;
  cluster: "mainnet-beta" | "devnet";
  chainId: number;
  slot: number | null;
  /** Median recent prioritization fee, micro-lamports per compute unit. null = unavailable. */
  priorityFeeMicroLamports: number | null;
  rttMs: number | null;
  /** The master live switch from settings — OFF unless the owner turned it on. */
  liveTradingEnabled: boolean;
  /** What the worker last reported: paper | live | idle. null = no heartbeat. */
  mode: "paper" | "live" | "idle" | null;
}

const CACHE_MS = 5_000;
let cache: { key: string; at: number; value: ChainInfo } | null = null;

async function rpc<T>(url: string, method: string, params: unknown[] = []): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6_000);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: ctrl.signal,
      cache: "no-store",
    });
    const j = (await res.json()) as { result?: T; error?: { message?: string } };
    if (j.error || j.result === undefined) throw new Error(j.error?.message ?? "no result");
    return j.result;
  } finally {
    clearTimeout(timer);
  }
}

function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

export async function GET() {
  const [settings, grant, hb] = await Promise.all([readSettingsFile(), readGrantFile(), readHeartbeat()]);
  // Follow the agent's cluster when it has one; otherwise show mainnet.
  const chainId = grant?.chainId === SOLANA_DEVNET ? SOLANA_DEVNET : SOLANA_MAINNET;
  const url = rpcUrlFor(chainId, settings);
  const liveTradingEnabled = settings.liveTradingEnabled ?? SETTINGS_DEFAULTS.liveTradingEnabled;
  const mode = hb?.mode ?? null;

  const key = `${chainId}|${url}|${liveTradingEnabled}|${mode}`;
  if (cache && cache.key === key && Date.now() - cache.at < CACHE_MS) return NextResponse.json(cache.value);

  const started = Date.now();
  const base: ChainInfo = {
    ok: false,
    healthy: null,
    cluster: chainForId(chainId).name,
    chainId,
    slot: null,
    priorityFeeMicroLamports: null,
    rttMs: null,
    liveTradingEnabled,
    mode,
  };

  const [slot, health, fees] = await Promise.allSettled([
    rpc<number>(url, "getSlot"),
    rpc<string>(url, "getHealth"),
    rpc<{ prioritizationFee: number }[]>(url, "getRecentPrioritizationFees"),
  ]);

  const value: ChainInfo = {
    ...base,
    ok: slot.status === "fulfilled",
    slot: slot.status === "fulfilled" ? slot.value : null,
    // getHealth returns the string "ok"; a lagging node returns an RPC error instead.
    healthy: health.status === "fulfilled" ? health.value === "ok" : slot.status === "fulfilled" ? false : null,
    priorityFeeMicroLamports:
      fees.status === "fulfilled" ? median(fees.value.map((f) => f.prioritizationFee)) : null,
    rttMs: slot.status === "fulfilled" ? Date.now() - started : null,
  };
  cache = { key, at: Date.now(), value };
  return NextResponse.json(value);
}
