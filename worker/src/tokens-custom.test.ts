/**
 * Owner-added tokens are the one path by which an arbitrary address enters the
 * agent's world, and it eventually reaches a policy allowlist. The shape gate is
 * therefore load-bearing, and is applied twice — here in core (used by the
 * settings API on the way in) and again in the worker's resolver on the way out.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isValidCustomToken } from "../../packages/core/src/index";

const ok = { symbol: "BONK", address: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", decimals: 5 };

describe("isValidCustomToken", () => {
  it("accepts a well-formed SPL entry", () => {
    assert.equal(isValidCustomToken(ok), true);
  });

  it("accepts the decimals Solana tokens actually use — 5, 6, 9", () => {
    for (const decimals of [0, 5, 6, 8, 9]) assert.equal(isValidCustomToken({ ...ok, decimals }), true, String(decimals));
  });

  it("accepts a $-prefixed ticker, which is how many Solana tokens are written", () => {
    assert.equal(isValidCustomToken({ ...ok, symbol: "$WIF" }), true);
  });

  it("REFUSES a malformed address — this becomes a policy allowlist entry", () => {
    assert.equal(isValidCustomToken({ ...ok, address: "0x123" }), false);
    assert.equal(isValidCustomToken({ ...ok, address: "not-an-address" }), false);
    assert.equal(isValidCustomToken({ ...ok, address: "" }), false);
    // An EVM address is never a valid Solana mint — the 0 alone is outside base58.
    assert.equal(isValidCustomToken({ ...ok, address: "0x00000000000000000000000000000000000000c1" }), false);
    // 31 chars — the off-by-one a truncated paste actually produces.
    assert.equal(isValidCustomToken({ ...ok, address: ok.address.slice(0, 31) }), false);
    // Characters base58 deliberately excludes: 0, O, I, l.
    assert.equal(isValidCustomToken({ ...ok, address: ok.address.replace(/./, "0") }), false);
    assert.equal(isValidCustomToken({ ...ok, address: ok.address.replace(/./, "l") }), false);
  });

  it("REFUSES a symbol carrying markup or separators that could confuse a prompt or a list", () => {
    assert.equal(isValidCustomToken({ ...ok, symbol: "<b>CATE</b>" }), false);
    assert.equal(isValidCustomToken({ ...ok, symbol: "CATE,NVDA" }), false);
    assert.equal(isValidCustomToken({ ...ok, symbol: "CA TE" }), false);
    assert.equal(isValidCustomToken({ ...ok, symbol: "" }), false);
    assert.equal(isValidCustomToken({ ...ok, symbol: "x".repeat(17) }), false);
  });

  it("REFUSES nonsense decimals — the asset model divides by 10^decimals", () => {
    assert.equal(isValidCustomToken({ ...ok, decimals: -1 }), false);
    assert.equal(isValidCustomToken({ ...ok, decimals: 99 }), false);
    assert.equal(isValidCustomToken({ ...ok, decimals: 5.5 }), false);
    assert.equal(isValidCustomToken({ ...ok, decimals: Number.NaN }), false);
    assert.equal(isValidCustomToken({ ...ok, decimals: "6" as unknown as number }), false);
  });

  it("REFUSES missing fields and non-objects", () => {
    assert.equal(isValidCustomToken({ symbol: "BONK", address: ok.address }), false);
    assert.equal(isValidCustomToken({ address: ok.address, decimals: 5 }), false);
    assert.equal(isValidCustomToken(null), false);
    assert.equal(isValidCustomToken("BONK"), false);
    assert.equal(isValidCustomToken(undefined), false);
  });
});
