import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CASH, STOCK_TOKENS, priceToNumber } from "../../../packages/core/src/index";
import { bestPairByMint, divergenceBps, parseJupiterPrices, readMarketPrices, type FetchLike } from "./prices";

const SOL = STOCK_TOKENS.find((t) => t.symbol === "SOL")!;
const BONK = STOCK_TOKENS.find((t) => t.symbol === "BONK")!;
const GUARDS = { minLiquidityUsd: 25_000, maxDivergenceBps: 500 };

const pair = (mint: string, symbol: string, priceUsd: string, liq: number, dexId = "orca") => ({
  baseToken: { address: mint, symbol },
  priceUsd,
  liquidity: { usd: liq },
  dexId,
});

/** A fake fetch routing DexScreener and Jupiter URLs to canned bodies. */
function fakeFetch(dex: unknown, jup: unknown, opts: { dexFails?: boolean; jupFails?: boolean } = {}): FetchLike {
  return async (url) => {
    const isDex = url.includes("dexscreener");
    if ((isDex && opts.dexFails) || (!isDex && opts.jupFails)) throw new Error("network down");
    return { ok: true, status: 200, json: async () => (isDex ? dex : jup) };
  };
}

describe("bestPairByMint", () => {
  it("keeps the DEEPEST pool per base mint", () => {
    const m = bestPairByMint([pair(SOL.address, "SOL", "100", 1_000), pair(SOL.address, "SOL", "105", 9_000_000, "raydium")]);
    assert.equal(m.get(SOL.address)?.price, 105);
    assert.equal(m.get(SOL.address)?.dex, "raydium");
  });

  it("ignores a pair where the token is only the QUOTE side", () => {
    const quoteSide = { baseToken: { address: "Other1111111111111111111111111111111111111" }, quoteToken: { address: SOL.address }, priceUsd: "1", liquidity: { usd: 1e9 } };
    assert.equal(bestPairByMint([quoteSide]).has(SOL.address), false);
  });

  it("drops pairs with no usable price and tolerates junk", () => {
    assert.equal(bestPairByMint([pair(SOL.address, "SOL", "0", 5), pair(SOL.address, "SOL", "abc", 5)]).size, 0);
    assert.equal(bestPairByMint(null).size, 0);
    assert.equal(bestPairByMint({ not: "an array" }).size, 0);
  });
});

describe("parseJupiterPrices / divergenceBps", () => {
  it("reads usdPrice per mint and skips bad entries", () => {
    const m = parseJupiterPrices({ a: { usdPrice: 1.5 }, b: { usdPrice: 0 }, c: {}, d: null });
    assert.deepEqual([...m], [["a", 1.5]]);
  });

  it("measures disagreement in bps around the midpoint", () => {
    assert.equal(divergenceBps(100, 100), 0);
    assert.equal(divergenceBps(100, 105), 488);
    assert.ok(divergenceBps(1, 0) > 0);
  });
});

describe("readMarketPrices", () => {
  it("accepts a deep, agreeing token and carries provenance", async () => {
    const f = fakeFetch([pair(SOL.address, "SOL", "107.5", 28_000_000)], { [SOL.address]: { usdPrice: 107.6 } });
    const m = await readMarketPrices([SOL], GUARDS, f);
    assert.equal(m.failed, false);
    const q = m.prices.get("SOL")!;
    assert.equal(q.source, "dexscreener");
    assert.equal(priceToNumber(q.price), 107.5);
    assert.match(q.detail ?? "", /\$28,000,000 deep/);
    assert.equal(m.refusals.size, 0);
  });

  it("keeps real precision for a sub-cent token — BONK would round to 330 at 8dp", async () => {
    const f = fakeFetch([pair(BONK.address, "Bonk", "0.000003300", 358_566)], { [BONK.address]: { usdPrice: 0.0000033 } });
    const m = await readMarketPrices([BONK], GUARDS, f);
    assert.ok(Math.abs(priceToNumber(m.prices.get("BONK")!.price) - 0.0000033) < 1e-12);
  });

  it("REFUSES a thin pool, with the reason, rather than pricing it", async () => {
    const f = fakeFetch([pair(BONK.address, "Bonk", "0.0000033", 4_000)], {});
    const m = await readMarketPrices([BONK], GUARDS, f);
    assert.equal(m.prices.has("BONK"), false);
    assert.match(m.refusals.get("BONK") ?? "", /\$4,000 is under the \$25,000 floor/);
    assert.equal(m.liquidityUsd.get("BONK"), 4_000);
  });

  it("REFUSES when the two independent sources disagree", async () => {
    const f = fakeFetch([pair(SOL.address, "SOL", "100", 5_000_000)], { [SOL.address]: { usdPrice: 130 } });
    const m = await readMarketPrices([SOL], GUARDS, f);
    assert.equal(m.prices.has("SOL"), false);
    assert.match(m.refusals.get("SOL") ?? "", /disagree/);
  });

  it("losing Jupiter does NOT block valuation — it is a cross-check, not a dependency", async () => {
    const f = fakeFetch([pair(SOL.address, "SOL", "100", 5_000_000)], null, { jupFails: true });
    const m = await readMarketPrices([SOL], GUARDS, f);
    assert.equal(m.prices.has("SOL"), true);
    assert.match(m.prices.get("SOL")!.detail ?? "", /uncrossed/);
  });

  it("a token with no market at all is refused, not zero-priced", async () => {
    const m = await readMarketPrices([SOL], GUARDS, fakeFetch([], {}));
    assert.match(m.refusals.get("SOL") ?? "", /no market/);
    assert.equal(m.prices.size, 0);
  });

  it("a total DexScreener outage reports `failed`, distinct from a refusal", async () => {
    // The distinction is load-bearing: `failed` holds the tick (a data gap),
    // while a refusal quarantines the holding. Mixing them would read an outage
    // as "everything is worth nothing" and trip the drawdown breaker.
    const m = await readMarketPrices([SOL], GUARDS, fakeFetch(null, null, { dexFails: true }));
    assert.equal(m.failed, true);
    assert.equal(m.refusals.size, 0);
    assert.equal(m.prices.size, 0);
  });

  it("batches DexScreener lookups at 30 mints per call", async () => {
    const many = Array.from({ length: 65 }, (_, i) => ({
      symbol: `T${i}`, name: `T${i}`, decimals: 6, address: `${"1".repeat(31)}${(i % 9) + 1}${String(i).padStart(2, "1")}`.slice(0, 44),
    }));
    const calls: string[] = [];
    const f: FetchLike = async (url) => {
      calls.push(url);
      return { ok: true, status: 200, json: async () => [] };
    };
    await readMarketPrices(many, GUARDS, f);
    assert.equal(calls.filter((u) => u.includes("dexscreener")).length, 3);
  });

  it("the cash token is not part of the registry price set", () => {
    assert.equal(STOCK_TOKENS.some((t) => t.address === CASH.USDC), false);
  });
});
