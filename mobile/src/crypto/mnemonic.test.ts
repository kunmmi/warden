import { describe, expect, it } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { SOLANA_DERIVATION_PATH, agentFromMnemonic, buildQuiz, newMnemonic, slip10Ed25519, validateMnemonic } from "./mnemonic";

/**
 * The recovery phrase is the only route back to a funded account, so these tests
 * are about a person locked out of their own money at the worst moment. The
 * validator has to be right AND it has to say something useful when it says no —
 * "invalid recovery phrase" gives someone staring at a piece of paper nothing to
 * act on.
 */

/**
 * The public BIP-39 test phrase. It is a well-known vector, not anyone's wallet —
 * never put a real phrase or key in a test file.
 */
const TEST_PHRASE = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

describe("agentFromMnemonic (SLIP-0010 ed25519, m/44'/501'/0'/0')", () => {
  it("matches SLIP-0010's published ed25519 test vector 1", () => {
    // https://github.com/satoshilabs/slips/blob/master/slip-0010.md, seed 000102…0f
    const seed = Uint8Array.from(Buffer.from("000102030405060708090a0b0c0d0e0f", "hex"));
    expect(Buffer.from(slip10Ed25519(seed, [])).toString("hex")).toBe(
      "2b4be7f19ee27bbf30c667b642d5f4aa69fd169872f8fc3059c08ebae2eb19e7",
    );
    expect(Buffer.from(slip10Ed25519(seed, [0])).toString("hex")).toBe(
      "68e0fe46dfb67e368c75379acec591dad19df3cde26e63b93a8e704f1dade7a3",
    );
  });

  it("derives the known address and seed for the test phrase", () => {
    // Cross-checked against @solana/web3.js Keypair.fromSeed(seed32) — and this is
    // also the address Phantom shows for this phrase's first account.
    const a = agentFromMnemonic(TEST_PHRASE);
    expect(SOLANA_DERIVATION_PATH).toBe("m/44'/501'/0'/0'");
    expect(Buffer.from(a.seed).toString("hex")).toBe(
      "37df573b3ac4ad5b522e064e25b63ea16bcbe79d449e81a0268d1047948bb445",
    );
    expect(a.address).toBe("HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk");
  });

  it("agrees with @solana/web3.js on the public key", () => {
    const a = agentFromMnemonic(TEST_PHRASE);
    const kp = Keypair.fromSeed(a.seed);
    expect(kp.publicKey.toBase58()).toBe(a.address);
    expect(Buffer.from(kp.secretKey).equals(Buffer.from(a.secretKey))).toBe(true);
  });

  it("lays the secret key out as seed || publicKey (64 bytes)", () => {
    const a = agentFromMnemonic(TEST_PHRASE);
    expect(a.secretKey).toHaveLength(64);
    expect(Buffer.from(a.secretKey.slice(0, 32)).equals(Buffer.from(a.seed))).toBe(true);
    expect(Buffer.from(a.secretKey.slice(32)).equals(Buffer.from(new PublicKey(a.address).toBytes()))).toBe(true);
  });
});

describe("newMnemonic", () => {
  it("produces a valid 12-word phrase that derives a base58 address", () => {
    const m = newMnemonic();
    expect(m.split(" ")).toHaveLength(12);
    expect(validateMnemonic(m).ok).toBe(true);
    expect(agentFromMnemonic(m).address).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  });

  it("is deterministic in the direction that matters — same phrase, same address", () => {
    // If this ever stopped holding, a correct recovery phrase would restore the
    // wrong wallet and the funds would look gone.
    const m = newMnemonic();
    expect(agentFromMnemonic(m).address).toBe(agentFromMnemonic(m).address);
  });

  it("does not repeat itself", () => {
    const seen = new Set(Array.from({ length: 20 }, () => newMnemonic()));
    expect(seen.size).toBe(20);
  });
});

describe("validateMnemonic", () => {
  it("accepts a valid phrase and normalises whitespace and case", () => {
    const m = newMnemonic();
    const messy = `  ${m.toUpperCase().split(" ").join("   ")}  `;
    const res = validateMnemonic(messy);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.mnemonic).toBe(m);
  });

  it("names the word that isn't in the list", () => {
    const m = newMnemonic().split(" ");
    m[4] = "zznotaword";
    const res = validateMnemonic(m.join(" "));
    expect(res.ok).toBe(false);
    // Someone re-reading their paper needs to know WHICH word to look at.
    if (!res.ok) expect(res.reason).toContain("zznotaword");
  });

  it("distinguishes a bad checksum from a misspelling", () => {
    // Every word is real but the phrase doesn't check out — that means order or a
    // substitution, not spelling, and saying so points at the right fix.
    const words = newMnemonic().split(" ");
    const swapped = [...words];
    [swapped[0], swapped[1]] = [swapped[1], swapped[0]];
    const res = validateMnemonic(swapped.join(" "));
    if (!res.ok) {
      expect(res.reason).toMatch(/order/i);
      expect(res.reason).not.toMatch(/spelling/i);
    }
  });

  it("rejects the wrong number of words and says how many were given", () => {
    const res = validateMnemonic("abandon abandon abandon");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toContain("3");
  });

  it("rejects empty input without pretending it's a word problem", () => {
    const res = validateMnemonic("   ");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toMatch(/enter/i);
  });
});

describe("buildQuiz", () => {
  it("asks about distinct positions, with the right answer present", () => {
    const m = newMnemonic();
    const words = m.split(" ");
    const quiz = buildQuiz(m, 3);

    expect(quiz).toHaveLength(3);
    expect(new Set(quiz.map((q) => q.index)).size).toBe(3);
    for (const q of quiz) {
      expect(q.answer).toBe(words[q.index]);
      expect(q.options).toContain(q.answer);
    }
  });

  it("offers four DISTINCT options, so the answer can't be found by elimination", () => {
    const m = newMnemonic();
    for (const q of buildQuiz(m, 3)) {
      expect(q.options).toHaveLength(4);
      expect(new Set(q.options).size).toBe(4);
    }
  });

  it("does not always put the answer in the same slot", () => {
    // A quiz whose answer is always first is a button, not a check.
    const m = newMnemonic();
    const positions = new Set<number>();
    for (let i = 0; i < 40; i++) {
      for (const q of buildQuiz(m, 3)) positions.add(q.options.indexOf(q.answer));
    }
    expect(positions.size).toBeGreaterThan(1);
  });

  it("asks about different positions across attempts", () => {
    // Re-rolling after a wrong answer only means something if the questions move.
    const m = newMnemonic();
    const seen = new Set<string>();
    for (let i = 0; i < 25; i++) seen.add(buildQuiz(m, 3).map((q) => q.index).join(","));
    expect(seen.size).toBeGreaterThan(1);
  });
});
