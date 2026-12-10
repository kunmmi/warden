/**
 * Steady Basket — the deterministic default strategy. No LLM anywhere.
 * DCA a fixed USDC amount into a weighted token basket on a schedule, never
 * spending the cash floor.
 *
 * A Strategy NEVER executes anything. It reads a snapshot and returns intents;
 * the runner pushes each intent through checkPolicy → quote → inspect →
 * simulate → send.
 */

import type { TradeIntent } from "../policy";
import type { Snapshot } from "./types";

export type { Snapshot };

export interface BasketLeg {
  symbol: string;
  token: string;
  weightBps: number; // sums to 10_000 across legs
}

export interface SteadyBasketConfig {
  legs: BasketLeg[];
  buyPerTickUsdg: bigint;
  /** Cash kept liquid: a buy that would dip below this is skipped. */
  idleFloorUsdg: bigint;
  /** The swap program the policy's target allowlist names (Jupiter). */
  swapProgram: string;
  usdg: string;
}

export function steadyBasketTick(cfg: SteadyBasketConfig, snap: Snapshot): TradeIntent[] {
  if (!snap.networkUp) return [];

  const intents: TradeIntent[] = [];
  // Keep the floor: only buy when the whole tick's spend leaves it untouched.
  if (snap.cashUsdg < cfg.buyPerTickUsdg + cfg.idleFloorUsdg) return intents;

  for (const leg of cfg.legs) {
    if (snap.pausedTokens.has(leg.token)) continue;
    if (snap.staleFeeds.has(leg.symbol)) continue; // no reference price → no trade
    const legAmount = (cfg.buyPerTickUsdg * BigInt(leg.weightBps)) / 10_000n;
    if (legAmount === 0n) continue;
    intents.push({
      kind: "swap",
      target: cfg.swapProgram,
      sellToken: cfg.usdg,
      buyToken: leg.token,
      sellAmountRaw: legAmount,
      notionalUsdg: legAmount,
    });
  }
  return intents;
}
