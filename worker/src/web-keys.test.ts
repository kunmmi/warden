import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Keypair } from "@solana/web3.js";
import bs58 from "bs58";
import { generateKeypair, parseSecretKey, validateCaps, validateWithdrawalAddresses } from "../../web/src/lib/keys";
import { LIVE_CONFIRM_PHRASE, isLiveConfirm } from "../../web/src/lib/live-confirm";
import { keypairFromGrant } from "./solana";

const goodCaps = { perTradeUsdg: 50, dailyUsdg: 500, expiryDays: 14, maxDrawdownPct: 10, maxOpsPerDay: 48 };

describe("web key handling", () => {
  it("generates a keypair the worker accepts", () => {
    const k = generateKeypair();
    const kp = keypairFromGrant(k);
    assert.equal(kp.publicKey.toBase58(), k.wallet);
  });

  it("round-trips an exported base58 key", () => {
    const k = generateKeypair();
    assert.deepEqual(parseSecretKey(k.secretKey), k);
    assert.deepEqual(parseSecretKey(`  ${k.secretKey}\n`), k);
  });

  it("accepts a Solana CLI id.json array", () => {
    const kp = Keypair.generate();
    const parsed = parseSecretKey(JSON.stringify(Array.from(kp.secretKey)));
    assert.equal(parsed.wallet, kp.publicKey.toBase58());
  });

  it("rejects an address, garbage, and a key whose public half is wrong", () => {
    const kp = Keypair.generate();
    assert.throws(() => parseSecretKey(kp.publicKey.toBase58()), /64 bytes/);
    assert.throws(() => parseSecretKey("not base58 !!!"), /valid secret key/);
    assert.throws(() => parseSecretKey(""), /paste/);
    assert.throws(() => parseSecretKey(undefined), /paste/);
    const bytes = Uint8Array.from(kp.secretKey);
    bytes[40] = (bytes[40] ?? 0) ^ 0xff; // corrupt the public half
    assert.throws(() => parseSecretKey(bs58.encode(bytes)), /corrupted/);
  });

  it("never echoes the pasted key in an error", () => {
    const secret = "definitely-not-a-key-0OIl";
    try {
      parseSecretKey(secret);
      assert.fail("should throw");
    } catch (e) {
      assert.ok(!(e as Error).message.includes(secret));
    }
  });

  it("validates cap ranges", () => {
    assert.ok("caps" in validateCaps(goodCaps));
    for (const bad of [
      { ...goodCaps, perTradeUsdg: 0 },
      { ...goodCaps, dailyUsdg: -1 },
      { ...goodCaps, expiryDays: 365 },
      { ...goodCaps, maxDrawdownPct: 99 },
      { ...goodCaps, maxOpsPerDay: 1.5 },
      { ...goodCaps, perTradeUsdg: 1000, dailyUsdg: 10 },
      { ...goodCaps, perTradeUsdg: "50" },
      null,
    ]) {
      assert.ok("errors" in validateCaps(bad), JSON.stringify(bad));
    }
  });

  it("validates withdrawal addresses exactly (base58 is case-sensitive)", () => {
    const own = Keypair.generate().publicKey.toBase58();
    const other = Keypair.generate().publicKey.toBase58();
    assert.deepEqual(validateWithdrawalAddresses(undefined, own), { addresses: [] });
    assert.deepEqual(validateWithdrawalAddresses([other, other], own), { addresses: [other] });
    assert.ok("errors" in validateWithdrawalAddresses([own], own));
    assert.ok("errors" in validateWithdrawalAddresses(["0x" + "a".repeat(40)], own));
    assert.ok("errors" in validateWithdrawalAddresses(["../../etc/passwd"], own));
    assert.ok("errors" in validateWithdrawalAddresses("nope", own));
    assert.ok("errors" in validateWithdrawalAddresses(Array(11).fill(other), own));
    // not lowercased: an all-lowercase mutation is accepted as shape-valid but is a DIFFERENT address
    const res = validateWithdrawalAddresses([other], own);
    assert.ok("addresses" in res && res.addresses[0] === other);
  });

  it("requires the exact typed phrase to turn live trading on", () => {
    assert.ok(isLiveConfirm(LIVE_CONFIRM_PHRASE));
    assert.ok(isLiveConfirm(`  ${LIVE_CONFIRM_PHRASE}  `));
    assert.ok(!isLiveConfirm("i understand real funds will move"));
    assert.ok(!isLiveConfirm("yes"));
    assert.ok(!isLiveConfirm(undefined));
    assert.equal(LIVE_CONFIRM_PHRASE, "I understand real funds will move");
  });
});
