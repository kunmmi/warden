/** Grant shapes shared by web (issuer) and worker (consumer). */

import type { Address } from "./address";
import { CASH, STOCK_TOKENS, type CustomToken } from "./tokens";

export interface GrantCaps {
  perTradeUsdg: number;
  dailyUsdg: number;
  expiryDays: number;
  maxDrawdownPct: number;
  maxOpsPerDay: number;
}

/**
 * The agent's capped hot wallet.
 *
 * THE SAFETY MODEL, STATED PLAINLY. This is not a smart account and nothing on
 * chain enforces the caps. The agent holds a local keypair; warden's own code
 * (worker/src/policy.ts) enforces the per-trade, daily, ops and drawdown limits
 * before anything is signed. A compromised or buggy worker could therefore spend
 * everything in this wallet. What bounds the loss is the one thing code cannot
 * be talked out of: how much you sent to the address. Fund it with what you are
 * prepared to lose and keep the rest elsewhere.
 */
export interface StoredGrant {
  /** Base58 public key of the hot wallet. Also the agent's id. */
  wallet: Address;
  /** Base58 64-byte secret key. Written 0600 on the owner's machine, never transmitted. */
  secretKey: string;
  caps: GrantCaps;
  grantedAt: number;
  expiresAt: number;
  /** SOLANA_MAINNET (101) or SOLANA_DEVNET (103). */
  chainId: number;
  /**
   * Addresses the owner pre-registered as places this wallet may send USDC to.
   * Empty / absent = the agent cannot transfer out at all.
   */
  withdrawalAddresses?: Address[];
  /** Owner-added mints the agent may trade beyond the curated registry. */
  grantTokens?: Address[];
}

/**
 * Mints every grant can trade without being asked to: cash plus the curated
 * registry. An owner-added entry that lands here needs no extra permission.
 * Case-sensitive — base58 is.
 */
export function builtinGrantTargets(_grant?: Pick<StoredGrant, "grantTokens"> | null): Set<string> {
  return new Set<string>([CASH.USDC, ...STOCK_TOKENS.map((t) => t.address)]);
}

/**
 * Every mint this grant may trade: the built-in set plus owner-added extras.
 * Unlike an EVM session key there is no per-token sell permission to be missing,
 * so "tradable" and "sellable" are the same set; whether an exit actually exists
 * is a live-liquidity question answered by a sell quote, not by the grant.
 */
export function sellableAssets(grant: Pick<StoredGrant, "grantTokens"> | null): Set<string> {
  const set = builtinGrantTargets(grant);
  for (const a of grant?.grantTokens ?? []) set.add(a);
  return set;
}

/** Which of the owner's configured custom tokens this grant covers. */
export function tokenCoverage(
  configured: readonly CustomToken[],
  grant: Pick<StoredGrant, "grantTokens"> | null | undefined,
): { covered: CustomToken[]; uncovered: CustomToken[] } {
  const tradable = sellableAssets(grant ?? null);
  const covered: CustomToken[] = [];
  const uncovered: CustomToken[] = [];
  for (const t of configured) (tradable.has(t.address) ? covered : uncovered).push(t);
  return { covered, uncovered };
}

/** Registry symbols the owner selected that this grant cannot trade. Always empty for registry tokens. */
export function uncoveredBasketSymbols(
  basketSymbols: readonly string[],
  grant: Pick<StoredGrant, "grantTokens"> | null | undefined,
): string[] {
  const tradable = sellableAssets(grant ?? null);
  return STOCK_TOKENS.filter((t) => basketSymbols.includes(t.symbol) && !tradable.has(t.address)).map(
    (t) => t.symbol,
  );
}
