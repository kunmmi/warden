import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CASH, JUPITER, STOCK_TOKENS, priceFromNumber } from "../../packages/core/src/index";
import { runBacktest, type Bar } from "./backtest";
import { steadyBasketTick, type SteadyBasketConfig } from "./strategies/steady-basket";
import { weekendGapTick, type WeekendGapConfig } from "./strategies/weekend-gap";
import type { AgentLimits } from "./policy";

const ROUTER = JUPITER.programId;
const USDC = CASH.USDC;
const SOL = STOCK_TOKENS.find((t) => t.symbol === "SOL")!.address;

const LEGS = new Map<string, string>([["SOL", SOL]]);
/** A USD price at PRICE_DECIMALS fixed-point. */
const usd = (v: number) => priceFromNumber(v);
const U = (v: number) => BigInt(Math.round(v * 1e6));

function limits(over: Partial<AgentLimits> = {}): AgentLimits {
  return {
    perTradeUsdg: U(50),
    dailyUsdg: U(10_000),
    allowedTargets: [ROUTER, USDC],
    allowedAssets: [USDC, SOL],
    maxDrawdownBps: 5_000,
    expiresAt: 10_000_000_000,
    maxOpsPerDay: 1_000,
    ...over,
  };
}

describe("runBacktest — real strategies, real policy, synthetic prices", () => {
  it("steady basket DCAs in; flat price + zero cost conserves equity", async () => {
    const cfg: SteadyBasketConfig = {
      legs: [{ symbol: "SOL", token: SOL, weightBps: 10_000 }],
      buyPerTickUsdg: U(25),
      idleFloorUsdg: U(50),
      swapProgram: ROUTER,
      usdg: USDC,
    };
    const bars: Bar[] = Array.from({ length: 5 }, (_, i) => ({
      tSec: 1000 + i * 60,
      prices: new Map([["SOL", usd(200)]]),
    }));

    const r = await runBacktest(
      {
        strategy: { name: "basket", tick: (s) => steadyBasketTick(cfg, s) },
        limits: limits(),
        legs: LEGS,
        initialCashUsdg: U(200),
        executionCostBps: 0,
      },
      bars,
    );

    assert.ok(r.executed > 0, "trades executed");
    assert.equal(r.finalEquityUsdg, U(200));
    assert.equal(r.maxDrawdownBps, 0);
  });

  it("the cash floor holds: the DCA stops once the next buy would dip below it", async () => {
    const cfg: SteadyBasketConfig = {
      legs: [{ symbol: "SOL", token: SOL, weightBps: 10_000 }],
      buyPerTickUsdg: U(25),
      idleFloorUsdg: U(50),
      swapProgram: ROUTER,
      usdg: USDC,
    };
    const bars: Bar[] = Array.from({ length: 10 }, (_, i) => ({
      tSec: 1000 + i * 60,
      prices: new Map([["SOL", usd(200)]]),
    }));
    const r = await runBacktest(
      {
        strategy: { name: "basket", tick: (s) => steadyBasketTick(cfg, s) },
        limits: limits(),
        legs: LEGS,
        initialCashUsdg: U(200),
        executionCostBps: 0,
      },
      bars,
    );
    // 200 → buys at 200, 175, 150, 125, 100, 75 (each leaves ≥ 50) = 6 buys, ending at 50.
    assert.equal(r.executed, 6);
  });

  it("execution costs show up as P&L drag, honestly", async () => {
    const cfg: SteadyBasketConfig = {
      legs: [{ symbol: "SOL", token: SOL, weightBps: 10_000 }],
      buyPerTickUsdg: U(25),
      idleFloorUsdg: 0n,
      swapProgram: ROUTER,
      usdg: USDC,
    };
    const bars: Bar[] = Array.from({ length: 3 }, (_, i) => ({
      tSec: 1000 + i * 60,
      prices: new Map([["SOL", usd(200)]]),
    }));
    const r = await runBacktest(
      {
        strategy: { name: "basket", tick: (s) => steadyBasketTick(cfg, s) },
        limits: limits(),
        legs: LEGS,
        initialCashUsdg: U(100),
        executionCostBps: 100, // 1% per swap
      },
      bars,
    );
    assert.ok(r.executed > 0, "it traded");
    assert.ok(r.pnlUsdg < 0n, "costs are drag");
  });

  it("weekend gap captures an up-gap: enter at close, exit at open, profit", async () => {
    const cfg: WeekendGapConfig = {
      legs: [{ symbol: "SOL", token: SOL, weightBps: 10_000 }],
      enterBudgetUsdg: U(100),
      swapProgram: ROUTER,
      usdg: USDC,
    };
    const closed = new Set(["SOL"]);
    const bars: Bar[] = [
      { tSec: 0, prices: new Map([["SOL", usd(200)]]) },
      { tSec: 60, prices: new Map([["SOL", usd(200)]]), staleSymbols: closed },
      { tSec: 120, prices: new Map([["SOL", usd(200)]]), staleSymbols: closed },
      { tSec: 180, prices: new Map([["SOL", usd(210)]]) },
      { tSec: 240, prices: new Map([["SOL", usd(210)]]) },
    ];
    const r = await runBacktest(
      {
        strategy: { name: "gap", tick: (s) => weekendGapTick(cfg, s) },
        limits: limits({ perTradeUsdg: U(200) }),
        legs: LEGS,
        initialCashUsdg: U(150),
        executionCostBps: 0,
      },
      bars,
    );
    assert.equal(r.executed, 2);
    assert.equal(r.pnlUsdg, U(5)); // 100 USDC position × +5%
  });

  it("the policy wall binds inside the backtest too", async () => {
    const cfg: SteadyBasketConfig = {
      legs: [{ symbol: "SOL", token: SOL, weightBps: 10_000 }],
      buyPerTickUsdg: U(100), // above the 50 per-trade cap
      idleFloorUsdg: 0n,
      swapProgram: ROUTER,
      usdg: USDC,
    };
    const r = await runBacktest(
      {
        strategy: { name: "basket", tick: (s) => steadyBasketTick(cfg, s) },
        limits: limits(),
        legs: LEGS,
        initialCashUsdg: U(500),
      },
      [{ tSec: 0, prices: new Map([["SOL", usd(200)]]) }],
    );
    assert.equal(r.executed, 0);
    assert.deepEqual(r.rejected, [{ rule: "per-trade-cap", count: 1 }]);
  });

  it("sub-cent tokens keep their precision (12dp prices) instead of rounding to nothing", async () => {
    const BONK = STOCK_TOKENS.find((t) => t.symbol === "BONK")!.address;
    const cfg: SteadyBasketConfig = {
      legs: [{ symbol: "BONK", token: BONK, weightBps: 10_000 }],
      buyPerTickUsdg: U(10),
      idleFloorUsdg: 0n,
      swapProgram: ROUTER,
      usdg: USDC,
    };
    const price = usd(0.0000033);
    const r = await runBacktest(
      {
        strategy: { name: "basket", tick: (s) => steadyBasketTick(cfg, s) },
        limits: limits({ allowedAssets: [USDC, BONK] }),
        legs: new Map([["BONK", BONK]]),
        initialCashUsdg: U(10),
        executionCostBps: 0,
      },
      [
        { tSec: 0, prices: new Map([["BONK", price]]) },
        { tSec: 60, prices: new Map([["BONK", price]]) },
      ],
    );
    assert.equal(r.executed, 1);
    // Flat price, zero cost: the $10 is conserved to within rounding dust.
    assert.ok(r.finalEquityUsdg >= U(10) - 1n && r.finalEquityUsdg <= U(10));
  });
});
