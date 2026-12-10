/**
 * Solana helpers for the marketing site. No network calls: the site never talks
 * to an RPC or an indexer, it only builds explorer links.
 *
 * Mints are copied from packages/core/src/tokens.ts (the curated registry).
 * Base58 addresses are case-sensitive — never lowercase one.
 */

export const EXPLORER = "https://solscan.io";

export interface RegistryToken {
  symbol: string;
  name: string;
  mint: string;
}

export const REGISTRY: RegistryToken[] = [
  { symbol: "JUP", name: "Jupiter", mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN" },
  { symbol: "JTO", name: "Jito", mint: "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL" },
  { symbol: "BONK", name: "Bonk", mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
  { symbol: "WIF", name: "dogwifhat", mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm" },
  { symbol: "PYTH", name: "Pyth Network", mint: "HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3" },
];

/** Shape check only: base58 alphabet (no 0 O I l), 32–44 characters. */
export function isAddress(v: string): boolean {
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v.trim());
}
