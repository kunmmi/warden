/**
 * Server-only: a wallet's on-chain balances (SOL + USDC + every SPL mint) read
 * through the worker's own reader, so the dashboard and the agent agree.
 *
 * Amounts leave as decimal STRINGS in raw units — bigint does not survive JSON,
 * and the client formats with each token's own decimals (see lib/format.ts).
 */

import { rpcUrlFor, makeConnection, readAccountBalances } from "../../../worker/src/solana";
import type { WardenSettings } from "@warden/core";

export interface WalletBalances {
  /** Native SOL, in lamports. */
  lamports: string;
  /** USDC, in 6dp raw units. */
  cashUsdg: string;
  /** Raw balance per SPL mint (includes USDC and wSOL). */
  tokens: Record<string, string>;
}

const TTL_MS = 10_000;
const TIMEOUT_MS = 10_000;
const cache = new Map<string, { at: number; value: WalletBalances | null; error: string | null }>();

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`RPC timed out after ${ms / 1000}s`)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

/**
 * Read balances, or report WHY it couldn't. An unreadable wallet is never
 * returned as an empty one: "0" would read as lost funds. Cached for a few
 * seconds because several dashboard panels poll the same endpoint.
 */
export async function readWalletBalances(
  wallet: string,
  chainId: number,
  settings: Pick<WardenSettings, "rpcMainnet" | "rpcDevnet">,
): Promise<{ balances: WalletBalances | null; error: string | null }> {
  const key = `${chainId}:${wallet}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return { balances: hit.value, error: hit.error };

  let value: WalletBalances | null = null;
  let error: string | null = null;
  try {
    const conn = makeConnection(rpcUrlFor(chainId, settings));
    const b = await withTimeout(readAccountBalances(conn, wallet), TIMEOUT_MS);
    const tokens: Record<string, string> = {};
    for (const [mint, amt] of b.tokens) tokens[mint] = amt.toString();
    value = { lamports: b.lamports.toString(), cashUsdg: b.cashUsdg.toString(), tokens };
  } catch (e) {
    // Never echo the RPC url (it may embed a key) — just the reason.
    error = (e instanceof Error ? e.message : String(e)).replace(/https?:\/\/\S+/g, "<rpc>");
  }
  cache.set(key, { at: Date.now(), value, error });
  return { balances: value, error };
}
