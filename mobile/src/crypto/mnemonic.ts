import { ed25519 } from "@noble/curves/ed25519";
import { hmac } from "@noble/hashes/hmac";
import { sha512 } from "@noble/hashes/sha512";
import { base58 } from "@scure/base";
import {
  generateMnemonic,
  mnemonicToSeedSync,
  validateMnemonic as bip39Validate,
} from "@scure/bip39";
import { wordlist as english } from "@scure/bip39/wordlists/english";

/**
 * BIP-39 phrase -> Solana agent keypair, with nothing but pure-JS noble/scure
 * code (no @solana/web3.js, so there is no Node-only path for Metro to trip on).
 *
 * The phrase IS the agent's key here. Deriving the keypair from a phrase rather
 * than storing raw key bytes is what makes it writable-down, and therefore
 * recoverable when a phone is lost, factory reset, or has its biometrics
 * re-enrolled. There is no smart account and no separate owner key any more:
 * one ed25519 keypair is the hot wallet, and whoever holds the phrase holds
 * whatever the wallet holds. Fund it with what you can afford to lose.
 *
 * Derivation is SLIP-0010 for ed25519 at m/44'/501'/0'/0' — the path Phantom
 * and Solflare use for their first account — so the same phrase imported into
 * those wallets shows the same address. Ed25519 SLIP-0010 only supports
 * hardened children, which is why every path segment below carries a `'`.
 */

/** The derivation path, exported so the UI can say exactly what it used. */
export const SOLANA_DERIVATION_PATH = "m/44'/501'/0'/0'";

const HARDENED = 0x80000000;
const PATH_INDEXES = [44, 501, 0, 0];

/** 12 words. 128 bits of entropy, the standard everyone's backup habits assume. */
export function newMnemonic(): string {
  return generateMnemonic(english, 128);
}

export interface AgentKeypair {
  /** Base58 public key. The agent's wallet address and its id. */
  address: string;
  /** 32-byte ed25519 seed. */
  seed: Uint8Array;
  /** 64-byte secret key in Solana's layout: seed || publicKey. */
  secretKey: Uint8Array;
  /** `secretKey` as base58 — the exact string StoredGrant.secretKey carries. */
  secretKeyBase58: string;
}

/** SLIP-0010 ed25519 child-key derivation. Exported for the test vector. */
export function slip10Ed25519(seed: Uint8Array, indexes: readonly number[] = PATH_INDEXES): Uint8Array {
  const enc = new TextEncoder();
  let I = hmac(sha512, enc.encode("ed25519 seed"), seed);
  let key = I.slice(0, 32);
  let chain = I.slice(32);
  for (const index of indexes) {
    const data = new Uint8Array(1 + 32 + 4);
    data[0] = 0x00;
    data.set(key, 1);
    // ser32(index | 0x80000000), big-endian.
    new DataView(data.buffer).setUint32(33, (index | HARDENED) >>> 0, false);
    I = hmac(sha512, chain, data);
    key = I.slice(0, 32);
    chain = I.slice(32);
  }
  return key;
}

/**
 * The agent keypair a phrase derives. Deterministic by design: if the same
 * phrase ever stopped giving the same address, a correct recovery phrase would
 * restore the wrong wallet and the funds would look gone.
 *
 * The BIP-39 stretch (PBKDF2, 2048 rounds of SHA-512) runs in JS, so expect
 * a noticeable fraction of a second on Hermes. Call it from an effect or an
 * event handler, not on every render.
 */
export function agentFromMnemonic(mnemonic: string): AgentKeypair {
  const seed64 = mnemonicToSeedSync(mnemonic);
  const seed = slip10Ed25519(seed64);
  const publicKey = ed25519.getPublicKey(seed);
  const secretKey = new Uint8Array(64);
  secretKey.set(seed, 0);
  secretKey.set(publicKey, 32);
  return {
    address: base58.encode(publicKey),
    seed,
    secretKey,
    secretKeyBase58: base58.encode(secretKey),
  };
}

/**
 * The base58 secret key, for the one caller that genuinely needs it: the recover
 * screen's "export this key into another wallet". Kept as a separate,
 * obviously-named function so that anything handling raw key material is
 * greppable and nobody reaches for it casually. Never log, store or transmit it.
 */
export function secretKeyFromMnemonic(mnemonic: string): string {
  return agentFromMnemonic(mnemonic).secretKeyBase58;
}

const WORDS = new Set(english);

/**
 * Validate a phrase the owner typed, and say WHICH word is wrong.
 *
 * "invalid recovery phrase" is a terrible message for someone restoring access to
 * their own money — it gives them nothing to correct. Naming the offending word,
 * and separating "not a BIP-39 word" from "checksum failed", turns a dead end into
 * a fixable typo. The checksum case specifically means every word is real but the
 * ORDER or one substitution is wrong, which is worth saying out loud.
 */
export function validateMnemonic(input: string): { ok: true; mnemonic: string } | { ok: false; reason: string } {
  const words = input.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return { ok: false, reason: "Enter your recovery phrase." };
  if (words.length !== 12 && words.length !== 24) {
    return { ok: false, reason: `A recovery phrase is 12 or 24 words — you entered ${words.length}.` };
  }
  const bad = words.find((w) => !WORDS.has(w));
  if (bad) return { ok: false, reason: `"${bad}" isn't a valid recovery word. Check the spelling.` };

  const mnemonic = words.join(" ");
  if (!bip39Validate(mnemonic, english)) {
    // Every word is real, so this is order or a single substitution — not spelling.
    return { ok: false, reason: "Those are all real words, but the phrase doesn't check out. Check the order." };
  }
  return { ok: true, mnemonic };
}

/**
 * Pick N distinct word positions to quiz on, and three decoys for each.
 *
 * The quiz is what turns "we showed you a phrase" into "you have actually got it
 * written down". Decoys come from the real wordlist and never include the correct
 * answer twice, because a quiz that can be passed by pattern-matching teaches the
 * owner nothing and gives us false confidence about their backup.
 */
export function buildQuiz(mnemonic: string, count = 3): { index: number; answer: string; options: string[] }[] {
  const words = mnemonic.split(" ");
  const picked = new Set<number>();
  while (picked.size < Math.min(count, words.length)) {
    picked.add(Math.floor(Math.random() * words.length));
  }
  return [...picked]
    .sort((a, b) => a - b)
    .map((index) => {
      const answer = words[index];
      const options = new Set<string>([answer]);
      while (options.size < 4) {
        const candidate = english[Math.floor(Math.random() * english.length)];
        if (candidate !== answer) options.add(candidate);
      }
      // Shuffle so the answer isn't always first.
      const shuffled = [...options].sort(() => Math.random() - 0.5);
      return { index, answer, options: shuffled };
    });
}
