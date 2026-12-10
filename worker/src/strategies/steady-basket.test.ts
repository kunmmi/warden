import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CASH, JUPITER, STOCK_TOKENS } from "../../../packages/core/src/index";
import { steadyBasketTick, type SteadyBasketConfig } from "./steady-basket";
import type { Snapshot } from "./types";

const ROUTER = JUPITER.programId;
const USDC = CASH.USDC;
const SOL = STOCK_TOKENS.find((t) => t.symbol === "SOL")!.address;
const JUP = STOCK_TOKENS.find((t) => t.symbol === "JUP")!.address;

function cfg(over: Partial<SteadyBasketConfig> = {}): SteadyBasketConfig {
  return {
    legs: [
      { symbol: "SOL", token: SOL, weightBps: 5_000 },
      { symbol: "JUP", token: JUP, weightBps: 5_000 },
    ],
    buyPerTickUsdg: 20_000_000n, // 20 USDC per tick
    idleFloorUsdg: 50_000_000n, // keep 50 USDC liquid
    swapProgram: ROUTER,
    usdg: USDC,
    ...over,
  };
}

function snap(over: Partial<Snapshot> = {}): Snapshot {
  return {
    cashUsdg: 100_000_000n, // 100 USDC
    holdings: new Map(),
    prices: new Map(),
    pausedTokens: new Set<string>(),
    staleFeeds: new Set<string>(),
    networkUp: true,
    spendHeadroomUsdg: 1_000_000_000_000n,
    perTradeCapUsdg: 1_000_000_000_000n,
    ...over,
  };
}

describe("steadyBasketTick", () => {
  it("splits one tick's budget across the legs by weight, selling USDC for each token", () => {
    const intents = steadyBasketTick(cfg(), snap());
    assert.equal(intents.length, 2);
    for (const i of intents) {
      assert.equal(i.kind, "swap");
      if (i.kind !== "swap") continue;
      assert.equal(i.target, ROUTER);
      assert.equal(i.sellToken, USDC);
      assert.equal(i.sellAmountRaw, 10_000_000n);
      assert.equal(i.notionalUsdg, 10_000_000n);
    }
    assert.deepEqual(
      intents.map((i) => (i.kind === "swap" ? i.buyToken : "")),
      [SOL, JUP],
    );
  });

  it("weights are honoured exactly", () => {
    const intents = steadyBasketTick(
      cfg({ legs: [{ symbol: "SOL", token: SOL, weightBps: 7_000 }, { symbol: "JUP", token: JUP, weightBps: 3_000 }] }),
      snap(),
    );
    assert.deepEqual(intents.map((i) => (i.kind === "swap" ? i.sellAmountRaw : 0n)), [14_000_000n, 6_000_000n]);
  });

  it("NEVER spends the cash floor: no buy unless the tick's spend leaves the floor intact", () => {
    // 60 cash, 20 to spend, 50 floor → would leave 40 < 50 → skip.
    assert.deepEqual(steadyBasketTick(cfg(), snap({ cashUsdg: 60_000_000n })), []);
    // Exactly spend + floor is enough.
    assert.equal(steadyBasketTick(cfg(), snap({ cashUsdg: 70_000_000n })).length, 2);
    // One raw unit short is not.
    assert.deepEqual(steadyBasketTick(cfg(), snap({ cashUsdg: 69_999_999n })), []);
  });

  it("with a zero floor it trades down to the last tick's budget", () => {
    assert.equal(steadyBasketTick(cfg({ idleFloorUsdg: 0n }), snap({ cashUsdg: 20_000_000n })).length, 2);
    assert.deepEqual(steadyBasketTick(cfg({ idleFloorUsdg: 0n }), snap({ cashUsdg: 19_999_999n })), []);
  });

  it("stands down entirely when the network is unhealthy", () => {
    assert.deepEqual(steadyBasketTick(cfg(), snap({ networkUp: false })), []);
  });

  it("skips a leg whose token is paused or whose price is stale", () => {
    const paused = steadyBasketTick(cfg(), snap({ pausedTokens: new Set([SOL]) }));
    assert.deepEqual(paused.map((i) => (i.kind === "swap" ? i.buyToken : "")), [JUP]);
    const stale = steadyBasketTick(cfg(), snap({ staleFeeds: new Set(["JUP"]) }));
    assert.deepEqual(stale.map((i) => (i.kind === "swap" ? i.buyToken : "")), [SOL]);
  });

  it("drops a leg whose share rounds to nothing instead of emitting a zero swap", () => {
    const intents = steadyBasketTick(
      cfg({ buyPerTickUsdg: 1n, legs: [{ symbol: "SOL", token: SOL, weightBps: 1 }] }),
      snap(),
    );
    assert.deepEqual(intents, []);
  });

  it("is a pure function of its inputs — same snapshot, same intents", () => {
    assert.deepEqual(steadyBasketTick(cfg(), snap()), steadyBasketTick(cfg(), snap()));
  });
});
