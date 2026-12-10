import type { Address } from "./address";
import { isSolanaAddress } from "./address";
import type { GrantCaps, StoredGrant } from "./grant";
import { builtinGrantTargets } from "./grant";
import { CASH_DECIMALS, isValidCustomToken, type CustomToken } from "./tokens";

/**
 * THE WALL — and what it is on Solana.
 *
 * On the EVM chain this project was forked from, the wall was a session-key
 * policy sealed into an ERC-4337 account: the CHAIN refused a UserOp that broke
 * a cap, so a fully compromised agent still could not overspend. Solana has no
 * equivalent for a plain keypair. Here the wall is worker/src/policy.ts, which
 * runs in the same process that holds the key. That is a weaker guarantee and
 * this file will not pretend otherwise:
 *
 *   - the caps stop a BUG, a runaway strategy or a bad model output;
 *   - they do NOT stop an attacker who owns the worker process;
 *   - the only hard bound on loss is how much SOL and USDC sits in the wallet.
 *
 * So the real control is funding discipline: send the agent what you are
 * prepared to lose. Everything below is the shared definition of what a grant
 * contains, imported by the dashboard, the CLI and the phone app so they cannot
 * drift apart.
 */

/** USDC amount (a plain number of dollars) as raw 6dp units. Scales through cents to stay float-safe. */
export const usdgUnits = (v: number): bigint => BigInt(Math.round(v * 100)) * 10n ** BigInt(CASH_DECIMALS - 2);

/**
 * The owner's choices that widen the wall beyond its default. Every field
 * defaults to the CLOSED position: the default wall trades the curated registry
 * and does nothing else.
 */
export interface WallOptions {
  extraTokens?: readonly CustomToken[];
  /**
   * Addresses USDC may be sent OUT to. EMPTY (the default) means the agent has
   * no transfer permission at all — chat /transfer refuses, strategies cannot
   * emit a transfer. Moving funds to an unregistered address is always possible
   * for the owner directly, by exporting the key or running `warden recover`.
   */
  withdrawalAddresses?: readonly Address[];
}

/**
 * Owner-added tokens that are well-formed, de-duplicated, and not already in the
 * built-in set. Shape is checked here so garbage never reaches the allowlist.
 */
export function usableExtraTokens(extraTokens: readonly CustomToken[] = []): CustomToken[] {
  const builtin = builtinGrantTargets();
  const seen = new Set<string>();
  const out: CustomToken[] = [];
  for (const t of extraTokens) {
    if (!isValidCustomToken(t) || builtin.has(t.address) || seen.has(t.address)) continue;
    seen.add(t.address);
    out.push(t);
  }
  return out;
}

/** Registered withdrawal addresses that are well-formed and unique. */
export function usableWithdrawalAddresses(addresses: readonly string[] = []): Address[] {
  return [...new Set(addresses.filter(isSolanaAddress))];
}

/** The fields of a StoredGrant derived from caps and options (everything but the key). */
export function buildWall(args: {
  caps: GrantCaps;
  options?: WallOptions;
  nowSec?: number;
}): Pick<StoredGrant, "caps" | "grantedAt" | "expiresAt" | "withdrawalAddresses" | "grantTokens"> {
  const grantedAt = args.nowSec ?? Math.floor(Date.now() / 1000);
  return {
    caps: args.caps,
    grantedAt,
    expiresAt: grantedAt + Math.round(args.caps.expiryDays * 86_400),
    withdrawalAddresses: usableWithdrawalAddresses(args.options?.withdrawalAddresses),
    grantTokens: usableExtraTokens(args.options?.extraTokens).map((t) => t.address),
  };
}
