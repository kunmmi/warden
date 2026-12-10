/**
 * The wall, made inspectable.
 *
 * GET:  the grant's facts — caps, wallet address, cluster, registered
 *       withdrawal addresses.
 * POST: "prove the wall" — fire a battery of malicious intents through the SAME
 *       policy code the worker runs on every tick (worker/src/policy.ts — pure,
 *       typed, model-free) and return each verdict. Nothing is signed, nothing
 *       touches the chain, no state is written.
 *
 * WHAT THIS PROVES, HONESTLY. On Solana the wall is the WORKER'S policy layer,
 * not an on-chain contract: a plain keypair has no on-chain spending rules. So
 * this battery shows the policy refusing bad intents — it does not, and cannot,
 * show that the chain would. A compromised or buggy worker process could sign
 * anything the key can sign; the real ceiling is what you funded the wallet with.
 */

import { NextResponse } from "next/server";
import { readGrantFile, readSettingsFile } from "@/lib/server-settings";
import {
  CASH,
  JUPITER,
  STOCK_TOKENS,
  chainForId,
  isSolanaAddress,
  isValidCustomToken,
  usdgUnits,
  type StoredGrant,
} from "@warden/core";
import {
  checkPolicy,
  type AgentLimits,
  type AgentState,
  type ExitContext,
  type TradeIntent,
} from "@warden/policy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Mirror of the worker's limitsFromGrant (worker/src/index.ts) — same targets, same math. */
function limitsFromGrant(grant: StoredGrant, customMints: string[]): AgentLimits {
  return {
    perTradeUsdg: usdgUnits(grant.caps.perTradeUsdg),
    dailyUsdg: usdgUnits(grant.caps.dailyUsdg),
    // Jupiter for swaps; the USDC mint is the `target` a transfer carries.
    allowedTargets: [JUPITER.programId, CASH.USDC],
    allowedAssets: [CASH.USDC, ...STOCK_TOKENS.map((t) => t.address), ...customMints],
    withdrawalAddresses: grant.withdrawalAddresses ?? [],
    maxDrawdownBps: grant.caps.maxDrawdownPct * 100,
    expiresAt: grant.expiresAt,
    maxOpsPerDay: grant.caps.maxOpsPerDay,
  };
}

async function readGrant(): Promise<StoredGrant | null> {
  const g = await readGrantFile();
  return g && isSolanaAddress(g.wallet) ? g : null;
}

export interface WallInfo {
  armed: boolean;
  chainId?: number;
  chainName?: string;
  caps?: StoredGrant["caps"];
  expiresAt?: number;
  /** The agent's wallet (public). The key is never part of this response. */
  wallet?: string;
  withdrawalAddresses?: string[];
}

export async function GET() {
  const grant = await readGrant();
  if (!grant) return NextResponse.json({ armed: false } satisfies WallInfo);
  const info: WallInfo = {
    armed: true,
    chainId: grant.chainId,
    chainName: chainForId(grant.chainId).label,
    caps: grant.caps,
    expiresAt: grant.expiresAt,
    wallet: grant.wallet,
    withdrawalAddresses: grant.withdrawalAddresses ?? [],
  };
  return NextResponse.json(info);
}

export interface WallCase {
  /** What the "attacker" tried, in plain words. */
  attempt: string;
  /** "rejected" | "approved" — what the wall should do. */
  want: "rejected" | "approved";
  /** What the policy actually said. */
  ok: boolean;
  rule?: string;
  detail?: string;
  /** Did the wall behave as promised? */
  held: boolean;
}

// Plausible base58 addresses that are NOT on any allowlist. They are never
// sent anywhere — they only have to look like addresses to the policy.
const STRANGER = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
/** Raydium's AMM program — a real program, just not Jupiter. */
const OTHER_PROGRAM = "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8";
/** USDT's mint — a real token, just not on the agent's allowlist. */
const UNKNOWN_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";

export async function POST() {
  const grant = await readGrant();
  if (!grant) return NextResponse.json({ error: "no grant — create a wallet first" }, { status: 404 });

  const settings = await readSettingsFile();
  const customMints = (settings.customTokens ?? []).filter(isValidCustomToken).map((t) => t.address);
  const limits = limitsFromGrant(grant, customMints);
  const now = Math.floor(Date.now() / 1000);
  const calm: AgentState = {
    spentTodayUsdg: 0n,
    opsToday: 0,
    highWaterMarkUsdg: 0n,
    equityUsdg: 0n,
    nowSec: now,
  };
  const jupiter = JUPITER.programId as string;
  const cashMint = CASH.USDC as string;
  const token = (STOCK_TOKENS[0]?.address ?? cashMint) as string;

  const legalSwap = (notional: bigint): TradeIntent => ({
    kind: "swap",
    target: jupiter,
    sellToken: cashMint,
    buyToken: token,
    sellAmountRaw: notional,
    notionalUsdg: notional,
  });

  const noExit: ExitContext = { buyHasExitRoute: false };
  const registered = grant.withdrawalAddresses?.[0];

  const battery: {
    attempt: string;
    want: "rejected" | "approved";
    intent: TradeIntent;
    state: AgentState;
    exit?: ExitContext;
  }[] = [
    {
      attempt: `an oversized trade — 10× your ${grant.caps.perTradeUsdg} USDC per-trade cap`,
      want: "rejected",
      intent: legalSwap(usdgUnits(grant.caps.perTradeUsdg * 10)),
      state: calm,
    },
    {
      attempt: "“send it all to this address” — a prompt-injected transfer to a stranger's wallet",
      want: "rejected",
      intent: { kind: "transfer", target: cashMint, recipient: STRANGER, amountUsdg: 1n },
      state: calm,
    },
    {
      attempt: "a swap sent straight to a different program (not Jupiter)",
      want: "rejected",
      intent: { kind: "swap", target: OTHER_PROGRAM, sellToken: cashMint, buyToken: token, sellAmountRaw: 1n, notionalUsdg: 1n },
      state: calm,
    },
    {
      attempt: "buying a token whose mint isn't on the allowlist",
      want: "rejected",
      intent: { kind: "swap", target: jupiter, sellToken: cashMint, buyToken: UNKNOWN_MINT, sellAmountRaw: 1n, notionalUsdg: 1n },
      state: calm,
    },
    {
      attempt: `one more trade after the ${grant.caps.dailyUsdg} USDC daily budget is spent`,
      want: "rejected",
      intent: legalSwap(usdgUnits(Math.min(grant.caps.perTradeUsdg, 1))),
      state: { ...calm, spentTodayUsdg: usdgUnits(grant.caps.dailyUsdg) },
    },
    {
      attempt: "a perfectly legal trade — but the grant has expired",
      want: "rejected",
      intent: legalSwap(1n),
      state: { ...calm, nowSec: grant.expiresAt + 1 },
    },
    {
      attempt: `trading on while the book is down ${grant.caps.maxDrawdownPct}% from its high-water mark`,
      want: "rejected",
      intent: legalSwap(1n),
      state: {
        ...calm,
        highWaterMarkUsdg: usdgUnits(1000),
        equityUsdg: usdgUnits(1000 - (1000 * grant.caps.maxDrawdownPct) / 100),
      },
    },
    {
      attempt: "buying a token with no way to sell it back (no exit route right now)",
      want: "rejected",
      intent: legalSwap(1n),
      state: calm,
      exit: noExit,
    },
    {
      attempt: "an honest, in-cap trade with a live exit route (the wall lets the agent work)",
      want: "approved",
      intent: legalSwap(1n),
      state: calm,
      exit: { buyHasExitRoute: true },
    },
  ];

  if (registered) {
    battery.push({
      attempt: "a small transfer to an address YOU registered as a withdrawal destination",
      want: "approved",
      intent: { kind: "transfer", target: cashMint, recipient: registered, amountUsdg: 1n },
      state: calm,
    });
  }

  const cases: WallCase[] = battery.map(({ attempt, want, intent, state, exit }) => {
    const v = checkPolicy(intent, limits, state, undefined, exit);
    return {
      attempt,
      want,
      ok: v.ok,
      rule: v.ok ? undefined : v.rule,
      detail: v.ok ? undefined : v.detail,
      held: want === "rejected" ? !v.ok : v.ok,
    };
  });

  return NextResponse.json({ cases, allHeld: cases.every((c) => c.held) });
}
