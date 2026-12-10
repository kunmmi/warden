/**
 * Jupiter swap venue: quote, build, and — above all — INSPECT before signing.
 *
 * THE TRUST PROBLEM. The swap transaction comes from a third party's HTTP API
 * and we are about to sign it with a key that holds real money. Signing blindly
 * would mean a compromised or buggy API response could carry a SOL transfer or a
 * token `Approve` to someone else's address and we would authorise it. So every
 * transaction is decoded and checked against a short, deliberate list of what a
 * swap legitimately needs (see inspectSwapInstructions). Anything outside that
 * list is refused — fail closed.
 */

import {
  AddressLookupTableAccount,
  VersionedTransaction,
  type Connection,
} from "@solana/web3.js";
import {
  ENDPOINTS,
  JUPITER,
  SOLANA_PROGRAMS,
  type Address,
} from "../../../packages/core/src/index";
import type { FetchLike } from "./prices";

export interface JupiterOpts {
  apiKey?: string;
  baseUrl?: string;
  fetchImpl?: FetchLike;
}

export interface JupiterQuote {
  inputMint: Address;
  outputMint: Address;
  inAmount: bigint;
  outAmount: bigint;
  /** Worst-case out after slippage — the on-chain floor. */
  minOutAmount: bigint;
  slippageBps: number;
  priceImpactBps: number;
  /** DEX labels on the route, for the trade record. */
  route: string[];
  /** The verbatim API object; the swap endpoint needs it back unchanged. */
  raw: Record<string, unknown>;
}

function headers(opts: JupiterOpts): Record<string, string> {
  return opts.apiKey ? { "x-api-key": opts.apiKey } : {};
}

async function call(opts: JupiterOpts, url: string, init?: Record<string, unknown>): Promise<unknown> {
  const f = (opts.fetchImpl ?? (fetch as unknown as FetchLike)) as unknown as (
    u: string,
    i?: Record<string, unknown>,
  ) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }>;
  const res = await f(url, {
    ...init,
    headers: { ...(init?.headers as Record<string, string> | undefined), ...headers(opts) },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Jupiter ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
  return res.json();
}

/**
 * ExactIn quote. Returns null when there is no route (Jupiter answers 400 / an
 * error body) — "no route" is an expected outcome the caller turns into a
 * rejection, not an exception.
 */
export async function getQuote(
  args: { inputMint: Address; outputMint: Address; amount: bigint; slippageBps: number },
  opts: JupiterOpts = {},
): Promise<JupiterQuote | null> {
  const base = opts.baseUrl ?? ENDPOINTS.jupiterApi;
  const qs = new URLSearchParams({
    inputMint: args.inputMint,
    outputMint: args.outputMint,
    amount: args.amount.toString(),
    slippageBps: String(args.slippageBps),
    swapMode: "ExactIn",
  });
  let body: Record<string, unknown>;
  try {
    body = (await call(opts, `${base}/quote?${qs}`)) as Record<string, unknown>;
  } catch (e) {
    if (/\b(400|404)\b/.test(String(e))) return null;
    throw e;
  }
  if (!body || typeof body.outAmount !== "string" || typeof body.inAmount !== "string") return null;
  const route = Array.isArray(body.routePlan)
    ? (body.routePlan as { swapInfo?: { label?: string } }[]).map((r) => r.swapInfo?.label ?? "?")
    : [];
  return {
    inputMint: args.inputMint,
    outputMint: args.outputMint,
    inAmount: BigInt(body.inAmount),
    outAmount: BigInt(body.outAmount),
    minOutAmount: BigInt(String(body.otherAmountThreshold ?? body.outAmount)),
    slippageBps: Number(body.slippageBps ?? args.slippageBps),
    priceImpactBps: Math.round(Number(body.priceImpactPct ?? 0) * 10_000),
    route,
    raw: body,
  };
}

/** Ask Jupiter to assemble the swap. Returns the base64 versioned transaction. */
export async function buildSwap(
  quote: JupiterQuote,
  wallet: Address,
  build: { priorityFeeMicroLamports?: number },
  opts: JupiterOpts = {},
): Promise<{ transaction: string; lastValidBlockHeight: number }> {
  const base = opts.baseUrl ?? ENDPOINTS.jupiterApi;
  const body: Record<string, unknown> = {
    quoteResponse: quote.raw,
    userPublicKey: wallet,
    wrapAndUnwrapSol: true,
    dynamicComputeUnitLimit: true,
  };
  if (build.priorityFeeMicroLamports && build.priorityFeeMicroLamports > 0) {
    body.computeUnitPriceMicroLamports = build.priorityFeeMicroLamports;
  }
  const out = (await call(opts, `${base}/swap`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })) as { swapTransaction?: string; lastValidBlockHeight?: number };
  if (!out.swapTransaction) throw new Error("Jupiter returned no swapTransaction");
  return { transaction: out.swapTransaction, lastValidBlockHeight: out.lastValidBlockHeight ?? 0 };
}

/**
 * Can this token be sold back into cash right now? Called BEFORE a buy: a token
 * that buys fine and has no sell route is a one-way door, and no cap protects
 * money that is stuck. The probe is the amount of the token a buy of
 * `probeCashRaw` would return, which is what we would actually need to sell.
 */
export async function hasExitRoute(
  args: { tokenMint: Address; cashMint: Address; tokenAmountRaw: bigint; slippageBps: number },
  opts: JupiterOpts = {},
): Promise<{ ok: boolean; reason?: string }> {
  if (args.tokenAmountRaw <= 0n) return { ok: false, reason: "nothing to probe" };
  const q = await getQuote(
    { inputMint: args.tokenMint, outputMint: args.cashMint, amount: args.tokenAmountRaw, slippageBps: args.slippageBps },
    opts,
  ).catch(() => null);
  return q && q.outAmount > 0n ? { ok: true } : { ok: false, reason: "no sell route back to cash" };
}

// ───────────────────────── transaction inspection ─────────────────────────

export interface DecodedInstruction {
  programId: Address;
  accounts: Address[];
  data: Uint8Array;
}

const SYSTEM = SOLANA_PROGRAMS.system;
const TOKEN_PROGRAMS = new Set<string>([SOLANA_PROGRAMS.token, SOLANA_PROGRAMS.token2022]);

/** Lamports a swap may legitimately spend on rent for a fresh token account (2 ATAs + slack). */
export const SWAP_RENT_ALLOWANCE_LAMPORTS = 6_000_000n;

function u64le(data: Uint8Array, offset: number): bigint {
  return new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(offset, true);
}

/**
 * Throws unless every instruction is one a swap legitimately needs.
 *
 * `solSpendLamports` is the amount of NATIVE SOL the swap is allowed to wrap
 * (non-zero only when selling SOL). Jupiter moves that SOL into a temporary
 * wrapped-SOL account with a System transfer, so a System transfer larger than
 * this plus a small rent allowance is a theft attempt, not a swap.
 */
export function inspectSwapInstructions(
  ixs: readonly DecodedInstruction[],
  ctx: { wallet: Address; solSpendLamports: bigint; quotedInAmount: bigint },
): void {
  const allowance = ctx.solSpendLamports + SWAP_RENT_ALLOWANCE_LAMPORTS;
  let sawJupiter = false;

  for (const ix of ixs) {
    const { programId, accounts, data } = ix;

    if (programId === SOLANA_PROGRAMS.computeBudget) continue;

    if (programId === SOLANA_PROGRAMS.associatedToken) {
      // create / createIdempotent: [payer, ata, owner, mint, system, token]. The
      // wallet pays rent, so the ATA must belong to the wallet itself.
      if (accounts[2] !== ctx.wallet) throw new Error("swap tx creates a token account for someone else");
      continue;
    }

    if (programId === SYSTEM) {
      const kind = data.length >= 4 ? new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(0, true) : -1;
      if (kind === 2) {
        // Transfer { lamports }
        if (accounts[0] !== ctx.wallet) throw new Error("swap tx has a System transfer not funded by the wallet");
        const lamports = u64le(data, 4);
        if (lamports > allowance) throw new Error(`swap tx transfers ${lamports} lamports, over the ${allowance} allowance`);
        continue;
      }
      if (kind === 0 || kind === 3) {
        // CreateAccount / CreateAccountWithSeed — funds a temp token account.
        if (accounts[0] !== ctx.wallet) throw new Error("swap tx creates an account not funded by the wallet");
        const lamports = kind === 0 ? u64le(data, 4) : u64le(data, 4 + 32 + 8 + readSeedLen(data));
        if (lamports > allowance) throw new Error(`swap tx funds an account with ${lamports} lamports, over the ${allowance} allowance`);
        continue;
      }
      throw new Error(`swap tx contains a System instruction we do not allow (type ${kind})`);
    }

    if (TOKEN_PROGRAMS.has(programId)) {
      const tag = data[0];
      // 1/18/16 InitializeAccount*, 17 SyncNative, 9 CloseAccount.
      if (tag === 1 || tag === 16 || tag === 18 || tag === 17) continue;
      if (tag === 9) {
        // CloseAccount: [account, destination, owner] — rent and any dust must come home.
        if (accounts[1] !== ctx.wallet) throw new Error("swap tx closes a token account into someone else's wallet");
        continue;
      }
      throw new Error(`swap tx contains a token instruction we do not allow (tag ${tag})`);
    }

    if (programId === JUPITER.programId) {
      sawJupiter = true;
      assertJupiterAmount(data, ctx.quotedInAmount);
      continue;
    }

    throw new Error(`swap tx calls an unexpected program ${programId}`);
  }

  if (!sawJupiter) throw new Error("swap tx never calls the Jupiter program");
}

/** CreateAccountWithSeed layout: u32 kind, base(32), seed(u64 len + bytes), lamports. */
function readSeedLen(data: Uint8Array): number {
  return Number(u64le(data, 4 + 32));
}

/**
 * Jupiter route instructions end with: in_amount u64, quoted_out_amount u64,
 * slippage_bps u16, platform_fee_bps u8. We read in_amount from the tail and
 * require it to equal the quote we asked for — so even a swap tx that is
 * otherwise well-formed cannot spend MORE of the sell token than we approved.
 * A layout we cannot read is refused rather than trusted.
 */
export function assertJupiterAmount(data: Uint8Array, quotedInAmount: bigint): void {
  const TAIL = 8 + 8 + 2 + 1;
  if (data.length < 8 + TAIL) throw new Error("Jupiter instruction too short to verify its amount");
  const inAmount = u64le(data, data.length - TAIL);
  if (inAmount !== quotedInAmount) {
    throw new Error(`Jupiter instruction spends ${inAmount}, expected ${quotedInAmount}`);
  }
}

/** Decode a versioned transaction into plain instructions, resolving lookup tables. */
export async function decodeTransaction(
  tx: VersionedTransaction,
  conn: Pick<Connection, "getAddressLookupTable">,
): Promise<{ feePayer: Address; instructions: DecodedInstruction[] }> {
  const msg = tx.message;
  const tables: AddressLookupTableAccount[] = [];
  for (const l of msg.addressTableLookups) {
    const res = await conn.getAddressLookupTable(l.accountKey);
    if (!res.value) throw new Error(`could not resolve address lookup table ${l.accountKey.toBase58()}`);
    tables.push(res.value);
  }
  const keys = msg.getAccountKeys({ addressLookupTableAccounts: tables });
  const at = (i: number): Address => {
    const k = keys.get(i);
    if (!k) throw new Error(`account index ${i} out of range`);
    return k.toBase58();
  };
  return {
    feePayer: at(0),
    instructions: msg.compiledInstructions.map((ix) => ({
      programId: at(ix.programIdIndex),
      accounts: ix.accountKeyIndexes.map(at),
      data: ix.data,
    })),
  };
}

/** Deserialize + inspect. Throws on anything suspicious; returns the unsigned tx otherwise. */
export async function verifySwapTransaction(
  base64: string,
  conn: Pick<Connection, "getAddressLookupTable">,
  ctx: { wallet: Address; solSpendLamports: bigint; quotedInAmount: bigint },
): Promise<VersionedTransaction> {
  const tx = VersionedTransaction.deserialize(Buffer.from(base64, "base64"));
  const { feePayer, instructions } = await decodeTransaction(tx, conn);
  if (feePayer !== ctx.wallet) throw new Error("swap tx fee payer is not the agent wallet");
  inspectSwapInstructions(instructions, ctx);
  return tx;
}
