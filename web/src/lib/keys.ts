/**
 * Server-only key handling for the agent wallet. Pure (no fs, no `@/` aliases) so
 * worker/src/web-keys.test.ts can import it.
 *
 * The secret key is a 64-byte ed25519 keypair (32-byte seed + 32-byte public
 * key), base58-encoded — the format Phantom and Solflare export and import.
 * The Solana CLI's id.json (a JSON array of 64 numbers) is accepted too.
 */

import { Keypair } from "@solana/web3.js";
import bs58 from "bs58";
import { isSolanaAddress, type GrantCaps } from "../../../packages/core/src/index";

export function generateKeypair(): { wallet: string; secretKey: string } {
  const kp = Keypair.generate();
  return { wallet: kp.publicKey.toBase58(), secretKey: bs58.encode(kp.secretKey) };
}

/** Parse a pasted secret key. Throws a user-readable Error — never echoes the input. */
export function parseSecretKey(input: unknown): { wallet: string; secretKey: string } {
  if (typeof input !== "string" || !input.trim()) throw new Error("paste the agent's secret key");
  const text = input.trim();
  let bytes: Uint8Array;
  try {
    if (text.startsWith("[")) {
      const arr = JSON.parse(text) as unknown;
      if (!Array.isArray(arr) || arr.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) throw new Error("bad array");
      bytes = Uint8Array.from(arr as number[]);
    } else {
      bytes = bs58.decode(text);
    }
  } catch {
    throw new Error("that isn't a valid secret key — expected a base58 string (or a Solana CLI id.json array)");
  }
  if (bytes.length !== 64) {
    throw new Error(
      `a secret key decodes to 64 bytes, this one is ${bytes.length}. A wallet ADDRESS (32 bytes) is not a key.`,
    );
  }
  let kp: Keypair;
  try {
    kp = Keypair.fromSecretKey(bytes); // validates the public half matches the seed
  } catch {
    throw new Error("that secret key is corrupted (its public half doesn't match its seed)");
  }
  return { wallet: kp.publicKey.toBase58(), secretKey: bs58.encode(kp.secretKey) };
}

const range = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;

/** Validate caps from an untrusted body. Returns the clean caps or a list of problems. */
export function validateCaps(raw: unknown): { caps: GrantCaps } | { errors: string[] } {
  const c = (raw && typeof raw === "object" ? raw : {}) as Partial<Record<keyof GrantCaps, unknown>>;
  const errors: string[] = [];
  if (!range(c.perTradeUsdg, 1, 1_000_000)) errors.push("per-trade cap must be 1–1,000,000 USDC");
  if (!range(c.dailyUsdg, 1, 10_000_000)) errors.push("daily cap must be 1–10,000,000 USDC");
  if (!range(c.expiryDays, 1, 90)) errors.push("expiry must be 1–90 days");
  if (!range(c.maxDrawdownPct, 1, 50)) errors.push("drawdown breaker must be 1–50%");
  if (!range(c.maxOpsPerDay, 1, 1_000) || !Number.isInteger(c.maxOpsPerDay)) {
    errors.push("trades per day must be a whole number 1–1,000");
  }
  if (range(c.perTradeUsdg, 1, 1e9) && range(c.dailyUsdg, 1, 1e9) && c.perTradeUsdg > c.dailyUsdg) {
    errors.push("the per-trade cap can't exceed the daily cap");
  }
  if (errors.length) return { errors };
  return {
    caps: {
      perTradeUsdg: c.perTradeUsdg as number,
      dailyUsdg: c.dailyUsdg as number,
      expiryDays: c.expiryDays as number,
      maxDrawdownPct: c.maxDrawdownPct as number,
      maxOpsPerDay: c.maxOpsPerDay as number,
    },
  };
}

/** Validate registered withdrawal addresses: base58, unique, not the agent wallet itself. */
export function validateWithdrawalAddresses(
  raw: unknown,
  ownWallet: string,
): { addresses: string[] } | { errors: string[] } {
  if (raw === undefined || raw === null || raw === "") return { addresses: [] };
  if (!Array.isArray(raw)) return { errors: ["withdrawal addresses must be a list"] };
  if (raw.length > 10) return { errors: ["at most 10 withdrawal addresses"] };
  const errors: string[] = [];
  const out: string[] = [];
  for (const a of raw) {
    // Exact, case-sensitive: base58 has no case-insensitive form.
    if (!isSolanaAddress(a)) errors.push(`"${String(a).slice(0, 48)}" is not a Solana address`);
    else if (a === ownWallet) errors.push("a withdrawal address can't be the agent wallet itself");
    else if (!out.includes(a)) out.push(a);
  }
  return errors.length ? { errors } : { addresses: out };
}
