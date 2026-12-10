/**
 * Solana addresses are base58 strings and they are CASE-SENSITIVE. Never
 * lowercase, uppercase or otherwise normalise one: `abc…` and `ABC…` are two
 * different accounts, and folding them together turns a valid mint into a
 * different (or nonexistent) one.
 */

/** A base58 Solana public key — a wallet, a token mint, or a program id. */
export type Address = string;

/** Base58 alphabet: no 0, O, I or l. A 32-byte key encodes to 32–44 characters. */
const BASE58_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/**
 * Shape check only. It cannot prove the string decodes to exactly 32 bytes or
 * that the account exists — callers that build transactions get that for free
 * from `new PublicKey(...)`. This is the cheap gate that stops garbage reaching
 * a policy allowlist, a file path or a URL.
 */
export function isSolanaAddress(value: unknown): value is Address {
  return typeof value === "string" && BASE58_ADDRESS.test(value);
}
