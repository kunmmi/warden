/**
 * Legs are what a strategy can actually trade. Resolving them from the shipped
 * registry alone is why an owner-added memecoin could be watched, priced and
 * valued — and then traded by nothing at all.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { STOCK_TOKENS } from "../../../packages/core/src/index";
import { legsForUniverse, watchTokensFor } from "./registry";

const CATE = { symbol: "CATE", address: "Cate1111111111111111111111111111111111111111" as const, decimals: 9 };
const universe = watchTokensFor(["SOL", "JUP"], [CATE]);

describe("legsForUniverse", () => {
  it("resolves an owner-added token into a real leg when it's selected", () => {
    const legs = legsForUniverse(["SOL", "CATE"], universe);
    assert.deepEqual(legs.map((l) => l.symbol), ["SOL", "CATE"]);
    assert.equal(legs.find((l) => l.symbol === "CATE")?.token, CATE.address);
  });

  it("does NOT trade a token merely because it was added — selection stays explicit", () => {
    // CATE is in the universe (watched, priced, valued) but not selected. A
    // token added to be tracked must not start being bought on its own.
    assert.deepEqual(legsForUniverse(["SOL"], universe).map((l) => l.symbol), ["SOL"]);
  });

  it("splits weight across the selected legs, memecoin or not", () => {
    const legs = legsForUniverse(["SOL", "JUP", "CATE"], universe);
    assert.equal(legs.length, 3);
    for (const l of legs) assert.equal(l.weightBps, 3333);
  });

  it("falls back to the shipped registry when no universe is passed", () => {
    const legs = legsForUniverse(["SOL", "CATE"]);
    assert.deepEqual(legs.map((l) => l.symbol), ["SOL"], "CATE isn't in STOCK_TOKENS");
  });

  it("ignores symbols that resolve to nothing", () => {
    assert.deepEqual(legsForUniverse(["NOPE"], universe), []);
  });

  it("keeps registry addresses authoritative when a symbol collides", () => {
    const impostor = { symbol: "SOL", address: "Imp11111111111111111111111111111111111111111" as const, decimals: 9 };
    const u = watchTokensFor(["SOL"], [impostor]);
    const real = STOCK_TOKENS.find((t) => t.symbol === "SOL")!;
    assert.equal(legsForUniverse(["SOL"], u)[0]?.token, real.address);
  });
});
