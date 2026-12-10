import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID,
  createApproveInstruction,
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
  createSetAuthorityInstruction,
  AuthorityType,
  getAssociatedTokenAddressSync,
  NATIVE_MINT,
} from "@solana/spl-token";
import { CASH, JUPITER } from "../../../packages/core/src/index";
import {
  assertJupiterAmount,
  getQuote,
  hasExitRoute,
  inspectSwapInstructions,
  verifySwapTransaction,
  type DecodedInstruction,
} from "./jupiter";

const wallet = Keypair.generate();
const W = wallet.publicKey.toBase58();
const ATTACKER = Keypair.generate().publicKey;
const IN_AMOUNT = 25_000_000n;

/** A Jupiter route instruction whose tail carries in_amount, as the real program's does. */
function jupiterIx(inAmount: bigint, accounts: PublicKey[] = [wallet.publicKey]): TransactionInstruction {
  const data = Buffer.alloc(8 + 12 + 8 + 8 + 2 + 1);
  data.writeBigUInt64LE(inAmount, 8 + 12);
  data.writeBigUInt64LE(24_000_000n, 8 + 12 + 8);
  data.writeUInt16LE(100, 8 + 12 + 16);
  data[8 + 12 + 18] = 0;
  return new TransactionInstruction({
    programId: new PublicKey(JUPITER.programId),
    keys: accounts.map((pubkey) => ({ pubkey, isSigner: false, isWritable: true })),
    data,
  });
}

function build(ixs: TransactionInstruction[], payer = wallet.publicKey): string {
  const msg = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: "11111111111111111111111111111111",
    instructions: ixs,
  }).compileToV0Message();
  return Buffer.from(new VersionedTransaction(msg).serialize()).toString("base64");
}

const noTables = { getAddressLookupTable: async () => ({ value: null }) } as never;
const ctx = (over: Partial<{ solSpendLamports: bigint; quotedInAmount: bigint }> = {}) => ({
  wallet: W,
  solSpendLamports: 0n,
  quotedInAmount: IN_AMOUNT,
  ...over,
});

const ata = getAssociatedTokenAddressSync(NATIVE_MINT, wallet.publicKey);

describe("verifySwapTransaction — accepts what a swap needs", () => {
  it("a USDC → token swap: compute budget, own ATA, Jupiter route", async () => {
    const tx = build([
      ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }),
      createAssociatedTokenAccountIdempotentInstruction(wallet.publicKey, ata, wallet.publicKey, NATIVE_MINT),
      jupiterIx(IN_AMOUNT),
    ]);
    await verifySwapTransaction(tx, noTables, ctx());
  });

  it("a SOL sale: wraps exactly the sold lamports into its own wSOL account, then unwraps home", async () => {
    const sell = 50_000_000n;
    const tx = build([
      createAssociatedTokenAccountIdempotentInstruction(wallet.publicKey, ata, wallet.publicKey, NATIVE_MINT),
      SystemProgram.transfer({ fromPubkey: wallet.publicKey, toPubkey: ata, lamports: Number(sell) }),
      new TransactionInstruction({ programId: TOKEN_PROGRAM_ID, keys: [{ pubkey: ata, isSigner: false, isWritable: true }], data: Buffer.from([17]) }), // SyncNative
      jupiterIx(sell),
      createCloseAccountInstruction(ata, wallet.publicKey, wallet.publicKey),
    ]);
    await verifySwapTransaction(tx, noTables, ctx({ solSpendLamports: sell, quotedInAmount: sell }));
  });
});

describe("verifySwapTransaction — refuses everything else", () => {
  const refuses = async (ixs: TransactionInstruction[], pattern: RegExp, over = {}, payer = wallet.publicKey) => {
    await assert.rejects(() => verifySwapTransaction(build(ixs, payer), noTables, ctx(over)), pattern);
  };

  it("a SOL transfer to someone else, larger than any rent allowance", async () => {
    await refuses(
      [SystemProgram.transfer({ fromPubkey: wallet.publicKey, toPubkey: ATTACKER, lamports: 5_000_000_000 }), jupiterIx(IN_AMOUNT)],
      /over the .* allowance/,
    );
  });

  it("a SOL sale that wraps MORE than it sells", async () => {
    const sell = 50_000_000n;
    await refuses(
      [SystemProgram.transfer({ fromPubkey: wallet.publicKey, toPubkey: ata, lamports: Number(sell) * 10 }), jupiterIx(sell)],
      /over the .* allowance/,
      { solSpendLamports: sell, quotedInAmount: sell },
    );
  });

  it("a System transfer when no SOL is being sold only gets the small rent allowance", async () => {
    await refuses(
      [SystemProgram.transfer({ fromPubkey: wallet.publicKey, toPubkey: ATTACKER, lamports: 100_000_000 }), jupiterIx(IN_AMOUNT)],
      /allowance/,
    );
  });

  it("a token Approve (delegating the wallet's USDC to an attacker)", async () => {
    const usdcAta = getAssociatedTokenAddressSync(new PublicKey(CASH.USDC), wallet.publicKey);
    await refuses(
      [createApproveInstruction(usdcAta, ATTACKER, wallet.publicKey, 1_000_000_000n), jupiterIx(IN_AMOUNT)],
      /token instruction we do not allow/,
    );
  });

  it("a SetAuthority (handing the account to someone else)", async () => {
    await refuses(
      [createSetAuthorityInstruction(ata, wallet.publicKey, AuthorityType.AccountOwner, ATTACKER), jupiterIx(IN_AMOUNT)],
      /token instruction we do not allow/,
    );
  });

  it("a CloseAccount whose rent and dust go to someone else", async () => {
    await refuses(
      [jupiterIx(IN_AMOUNT), createCloseAccountInstruction(ata, ATTACKER, wallet.publicKey)],
      /closes a token account into someone else/,
    );
  });

  it("an associated token account created for someone else's benefit", async () => {
    await refuses(
      [createAssociatedTokenAccountIdempotentInstruction(wallet.publicKey, ata, ATTACKER, NATIVE_MINT), jupiterIx(IN_AMOUNT)],
      /token account for someone else/,
    );
  });

  it("an unknown program", async () => {
    const rogue = new TransactionInstruction({ programId: Keypair.generate().publicKey, keys: [], data: Buffer.alloc(1) });
    await refuses([rogue, jupiterIx(IN_AMOUNT)], /unexpected program/);
  });

  it("a transaction that never calls Jupiter at all", async () => {
    await refuses([ComputeBudgetProgram.setComputeUnitLimit({ units: 1 })], /never calls the Jupiter program/);
  });

  it("a Jupiter route that spends MORE than the approved quote", async () => {
    await refuses([jupiterIx(IN_AMOUNT * 100n)], /spends .*expected/);
  });

  it("a fee payer that is not the agent wallet", async () => {
    await refuses([jupiterIx(IN_AMOUNT)], /fee payer is not the agent wallet/, {}, ATTACKER);
  });
});

describe("inspectSwapInstructions / assertJupiterAmount — direct", () => {
  const ix = (programId: string, accounts: string[], data: number[]): DecodedInstruction => ({
    programId,
    accounts,
    data: Uint8Array.from(data),
  });

  it("refuses an unreadable (too short) Jupiter instruction rather than trusting it", () => {
    assert.throws(() => assertJupiterAmount(new Uint8Array(10), 1n), /too short/);
  });

  it("refuses System instructions that are not transfers or account creation", () => {
    // type 1 = Assign — hands an account to another program.
    const assign = ix("11111111111111111111111111111111", [W], [1, 0, 0, 0]);
    assert.throws(() => inspectSwapInstructions([assign], ctx()), /System instruction we do not allow/);
  });

  it("refuses a System transfer funded by anyone but the wallet", () => {
    const t = ix("11111111111111111111111111111111", [ATTACKER.toBase58(), W], [2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]);
    assert.throws(() => inspectSwapInstructions([t], ctx()), /not funded by the wallet/);
  });
});

describe("getQuote / hasExitRoute — against a fake Jupiter", () => {
  const ok = (body: unknown) => async () => ({ ok: true, status: 200, json: async () => body, text: async () => "" });
  const bad = (status: number) => async () => ({ ok: false, status, json: async () => ({}), text: async () => "no route" });
  const quoteBody = {
    inAmount: "1000000",
    outAmount: "9300000",
    otherAmountThreshold: "9207000",
    slippageBps: 100,
    priceImpactPct: "0.0012",
    routePlan: [{ swapInfo: { label: "Orca" } }, { swapInfo: { label: "Raydium" } }],
  };

  it("parses a quote into raw bigints, the slippage floor and the route", async () => {
    const q = await getQuote({ inputMint: CASH.USDC, outputMint: CASH.WSOL, amount: 1_000_000n, slippageBps: 100 }, { fetchImpl: ok(quoteBody) as never });
    assert.ok(q);
    assert.equal(q.inAmount, 1_000_000n);
    assert.equal(q.outAmount, 9_300_000n);
    assert.equal(q.minOutAmount, 9_207_000n);
    assert.equal(q.priceImpactBps, 12);
    assert.deepEqual(q.route, ["Orca", "Raydium"]);
  });

  it("returns null (not an exception) when there is no route", async () => {
    const q = await getQuote({ inputMint: CASH.USDC, outputMint: CASH.WSOL, amount: 1n, slippageBps: 100 }, { fetchImpl: bad(400) as never });
    assert.equal(q, null);
  });

  it("still throws on a genuine outage, so the caller fails closed instead of reading 'no route'", async () => {
    await assert.rejects(() => getQuote({ inputMint: CASH.USDC, outputMint: CASH.WSOL, amount: 1n, slippageBps: 100 }, { fetchImpl: bad(503) as never }), /503/);
  });

  it("hasExitRoute is true only when a sell quote returns something", async () => {
    const yes = await hasExitRoute({ tokenMint: CASH.WSOL, cashMint: CASH.USDC, tokenAmountRaw: 5n, slippageBps: 100 }, { fetchImpl: ok(quoteBody) as never });
    assert.equal(yes.ok, true);
    const no = await hasExitRoute({ tokenMint: CASH.WSOL, cashMint: CASH.USDC, tokenAmountRaw: 5n, slippageBps: 100 }, { fetchImpl: bad(400) as never });
    assert.equal(no.ok, false);
    const none = await hasExitRoute({ tokenMint: CASH.WSOL, cashMint: CASH.USDC, tokenAmountRaw: 0n, slippageBps: 100 }, { fetchImpl: ok(quoteBody) as never });
    assert.equal(none.ok, false);
  });

  it("sends the API key as a header when one is configured", async () => {
    let seen: Record<string, string> | undefined;
    const spy = async (_u: string, init?: { headers?: Record<string, string> }) => {
      seen = init?.headers;
      return { ok: true, status: 200, json: async () => quoteBody, text: async () => "" };
    };
    await getQuote({ inputMint: CASH.USDC, outputMint: CASH.WSOL, amount: 1n, slippageBps: 100 }, { fetchImpl: spy as never, apiKey: "k-123" });
    assert.equal(seen?.["x-api-key"], "k-123");
  });
});
