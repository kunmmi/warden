/**
 * The watch set is where an owner-supplied mint first becomes something the
 * worker reads balances for and prices. The curated registry has verified
 * addresses behind it; a settings entry has whatever the owner pasted. Those two
 * must never be able to swap places.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { STOCK_TOKENS } from "../../../packages/core/src/index";
import { watchTokensFor } from "./registry";

// Real-shaped base58 mints (not registry members).
const CATE = { symbol: "CATE", address: "Cate1111111111111111111111111111111111111111", decimals: 9 };
const SIXDP = { symbol: "SIXDP", address: "Six11111111111111111111111111111111111111111", decimals: 6 };
const SOL_REAL = STOCK_TOKENS.find((t) => t.symbol === "SOL")!;

describe("watchTokensFor", () => {
  it("returns just the basket when nothing was added", () => {
    const w = watchTokensFor(["SOL", "JUP"], []);
    assert.deepEqual(w.map((t) => t.symbol), ["SOL", "JUP"]);
  });

  it("appends owner tokens carrying their own decimals", () => {
    const w = watchTokensFor(["SOL"], [CATE, SIXDP]);
    assert.deepEqual(w.map((t) => t.symbol), ["SOL", "CATE", "SIXDP"]);
    assert.equal(w.find((t) => t.symbol === "SIXDP")!.decimals, 6);
    assert.equal(w.find((t) => t.symbol === "CATE")!.decimals, 9);
  });

  it("REFUSES to let a settings entry shadow a registry symbol", () => {
    // A hostile (or just wrong) mint under a real ticker would otherwise be
    // read, priced and traded as if it were the registry token.
    const impostor = { symbol: "SOL", address: "Imp11111111111111111111111111111111111111111", decimals: 9 };
    const w = watchTokensFor(["SOL"], [impostor]);
    assert.equal(w.length, 1);
    assert.equal(w[0]?.address, SOL_REAL.address, "the verified address wins");
  });

  it("blocks the shadow even when the registry token isn't in the basket", () => {
    // JUP is a real registry token; not selecting it must not open its ticker up.
    const impostor = { symbol: "JUP", address: "Imp11111111111111111111111111111111111111111", decimals: 6 };
    assert.deepEqual(watchTokensFor(["SOL"], [impostor]).map((t) => t.symbol), ["SOL"]);
  });

  it("is case-insensitive about TICKER collisions", () => {
    const impostor = { symbol: "sol", address: "Imp11111111111111111111111111111111111111111", decimals: 9 };
    assert.deepEqual(watchTokensFor(["SOL"], [impostor]).map((t) => t.symbol), ["SOL"]);
  });

  it("drops a duplicate mint even under a different ticker", () => {
    const dupe = { symbol: "CATE2", address: CATE.address, decimals: 9 };
    assert.deepEqual(watchTokensFor([], [CATE, dupe]).map((t) => t.symbol), ["CATE"]);
  });

  it("treats mints as CASE-SENSITIVE — a case-variant is a different token, not a duplicate", () => {
    const variant = { symbol: "CATE3", address: CATE.address.toLowerCase(), decimals: 9 };
    assert.deepEqual(watchTokensFor([], [CATE, variant]).map((t) => t.symbol), ["CATE", "CATE3"]);
  });
});
