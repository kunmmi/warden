import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CASH, STOCK_TOKENS, priceFromNumber, type PriceQuote } from "../../packages/core/src/index";
import { positionValueUsdg, readPositions } from "./positions";
import type { AccountBalances } from "./solana";

const SOL = STOCK_TOKENS.find((t) => t.symbol === "SOL")!;
const BONK = STOCK_TOKENS.find((t) => t.symbol === "BONK")!;
const JUP = STOCK_TOKENS.find((t) => t.symbol === "JUP")!;

const quote = (usd: number, stale = false): PriceQuote => ({ price: priceFromNumber(usd), stale, source: "dexscreener" });
const bal = (lamports: bigint, tokens: Record<string, bigint> = {}): AccountBalances => ({
  lamports,
  cashUsdg: tokens[CASH.USDC] ?? 0n,
  tokens: new Map(Object.entries(tokens)),
});

describe("positionValueUsdg — per-token decimals", () => {
  it("values 1 SOL (9dp) at $100 as 100 USDG", () => {
    assert.equal(positionValueUsdg({ rawBalance: 1_000_000_000n, price: priceFromNumber(100), decimals: 9 }), 100_000_000n);
  });

  it("values 1,000,000 BONK (5dp) at $0.0000033 as $3.30", () => {
    const v = positionValueUsdg({ rawBalance: 100_000_000_000n, price: priceFromNumber(0.0000033), decimals: 5 });
    assert.equal(v, 3_300_000n);
  });

  it("values a 6dp token without assuming 9 or 18", () => {
    assert.equal(positionValueUsdg({ rawBalance: 2_500_000n, price: priceFromNumber(0.4), decimals: 6 }), 1_000_000n);
  });

  it("a wrong decimals assumption would be off by orders of magnitude — guard it", () => {
    const right = positionValueUsdg({ rawBalance: 1_000_000_000n, price: priceFromNumber(100), decimals: 9 });
    const wrong = positionValueUsdg({ rawBalance: 1_000_000_000n, price: priceFromNumber(100), decimals: 6 });
    assert.equal(wrong / right, 1000n);
  });

  it("is exactly zero for a zero balance", () => {
    assert.equal(positionValueUsdg({ rawBalance: 0n, price: priceFromNumber(100), decimals: 9 }), 0n);
  });
});

describe("readPositions", () => {
  const prices = new Map<string, PriceQuote>([["SOL", quote(100)], ["JUP", quote(0.5)]]);

  it("values SOL from lamports ABOVE the fee reserve — the reserve is gas, not exposure", () => {
    // 1.01 SOL held; 0.01 is reserved → 1.00 SOL is the position.
    const r = readPositions({ balances: bal(1_010_000_000n), tokens: [SOL], prices, refusals: new Map() });
    assert.equal(r.positions.length, 1);
    assert.equal(r.positions[0]!.rawBalance, 1_000_000_000n);
    assert.equal(r.positions[0]!.valueUsdg, 100_000_000n);
  });

  it("a wallet with only the fee reserve holds no SOL position", () => {
    const r = readPositions({ balances: bal(10_000_000n), tokens: [SOL], prices, refusals: new Map() });
    assert.equal(r.positions.length, 0);
  });

  it("counts already-wrapped SOL as part of the position", () => {
    const r = readPositions({ balances: bal(10_000_000n, { [CASH.WSOL]: 500_000_000n }), tokens: [SOL], prices, refusals: new Map() });
    assert.equal(r.positions[0]!.rawBalance, 500_000_000n);
  });

  it("reads SPL balances from the wallet's token accounts", () => {
    const r = readPositions({ balances: bal(0n, { [JUP.address]: 4_000_000n }), tokens: [JUP], prices, refusals: new Map() });
    assert.equal(r.positions[0]!.valueUsdg, 2_000_000n);
  });

  it("cash is never a position", () => {
    const cash = { symbol: "USDC", name: "USD Coin", address: CASH.USDC, decimals: 6 };
    const r = readPositions({ balances: bal(0n, { [CASH.USDC]: 50_000_000n }), tokens: [cash], prices, refusals: new Map() });
    assert.equal(r.positions.length, 0);
  });

  it("held but REFUSED by the market → unpricedByDesign (quarantine), not a data gap", () => {
    const r = readPositions({
      balances: bal(0n, { [BONK.address]: 1_000_000n }),
      tokens: [BONK],
      prices,
      refusals: new Map([["BONK", "pool depth $4,000 is under the floor"]]),
    });
    assert.deepEqual(r.unpricedByDesign, ["BONK"]);
    assert.deepEqual(r.missingPrice, []);
  });

  it("held with NO price and NO refusal → missingPrice (transient), so the tick holds", () => {
    const r = readPositions({ balances: bal(0n, { [BONK.address]: 1_000_000n }), tokens: [BONK], prices, refusals: new Map() });
    assert.deepEqual(r.missingPrice, ["BONK"]);
    assert.deepEqual(r.unpricedByDesign, []);
  });

  it("a total price outage is a data gap even for a token that was previously refused", () => {
    const r = readPositions({
      balances: bal(0n, { [BONK.address]: 1_000_000n }),
      tokens: [BONK],
      prices: new Map(),
      refusals: new Map([["BONK", "stale reason"]]),
      pricesFailed: true,
    });
    assert.deepEqual(r.missingPrice, ["BONK"]);
  });

  it("tokens not held are simply absent — not a coverage gap", () => {
    const r = readPositions({ balances: bal(0n), tokens: [SOL, JUP, BONK], prices, refusals: new Map() });
    assert.deepEqual(r, { positions: [], missingPrice: [], unpricedByDesign: [] });
  });
});
