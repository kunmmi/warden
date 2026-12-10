/**
 * The executor is the only code that signs and sends. These tests drive it with
 * a fake Jupiter and a fake RPC connection and assert the property that matters
 * most: NOTHING IS SENT unless every check before the send has passed.
 */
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
import { CASH, JUPITER } from "../../packages/core/src/index";
import { NoRouteError, createAgentExecutor, dryRunSwap, type SwapRequest } from "./executor";

const keypair = Keypair.generate();
const WALLET = keypair.publicKey;
const IN_AMOUNT = 25_000_000n;

function jupiterIx(inAmount: bigint): TransactionInstruction {
  const data = Buffer.alloc(8 + 12 + 8 + 8 + 2 + 1);
  data.writeBigUInt64LE(inAmount, 8 + 12);
  return new TransactionInstruction({
    programId: new PublicKey(JUPITER.programId),
    keys: [{ pubkey: WALLET, isSigner: true, isWritable: true }],
    data,
  });
}

function swapTxBase64(ixs: TransactionInstruction[], payer: PublicKey = WALLET): string {
  const msg = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: "11111111111111111111111111111111",
    instructions: ixs,
  }).compileToV0Message();
  return Buffer.from(new VersionedTransaction(msg).serialize()).toString("base64");
}

interface Rig {
  conn: never;
  sent: Uint8Array[];
  simulated: number;
  jupiter: { fetchImpl: never };
  swapCalls: number;
}

function rig(over: {
  quote?: Record<string, unknown> | null | "outage";
  tx?: string;
  simErr?: unknown;
  confirmErr?: unknown;
  signature?: string;
} = {}): Rig {
  const r = { sent: [] as Uint8Array[], simulated: 0, swapCalls: 0 } as Rig;
  const quoteBody =
    over.quote === undefined
      ? { inAmount: IN_AMOUNT.toString(), outAmount: "230000000", otherAmountThreshold: "227700000", slippageBps: 100, priceImpactPct: "0.001", routePlan: [{ swapInfo: { label: "Orca" } }] }
      : over.quote;
  const fetchImpl = async (url: string) => {
    if (url.includes("/quote")) {
      if (quoteBody === "outage") return { ok: false, status: 503, json: async () => ({}), text: async () => "down" };
      if (quoteBody === null) return { ok: false, status: 400, json: async () => ({}), text: async () => "no route" };
      return { ok: true, status: 200, json: async () => quoteBody, text: async () => "" };
    }
    r.swapCalls += 1;
    return {
      ok: true,
      status: 200,
      json: async () => ({ swapTransaction: over.tx ?? swapTxBase64([ComputeBudgetProgram.setComputeUnitLimit({ units: 1 }), jupiterIx(IN_AMOUNT)]), lastValidBlockHeight: 1_000 }),
      text: async () => "",
    };
  };
  r.conn = {
    getAddressLookupTable: async () => ({ value: null }),
    simulateTransaction: async () => {
      r.simulated += 1;
      return { value: { err: over.simErr ?? null, logs: ["Program log: ok"] } };
    },
    sendRawTransaction: async (raw: Uint8Array) => {
      r.sent.push(raw);
      return over.signature ?? "SIG123";
    },
    confirmTransaction: async () => ({ value: { err: over.confirmErr ?? null } }),
    getLatestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1_000 }),
  } as never;
  r.jupiter = { fetchImpl: fetchImpl as never };
  return r;
}

const REQ: SwapRequest = {
  sellMint: CASH.USDC,
  buyMint: CASH.WSOL,
  sellAmountRaw: IN_AMOUNT,
  slippageBps: 100,
  maxPriceImpactBps: 300,
};

describe("executor.swap — the gauntlet", () => {
  it("happy path: quote → inspect → simulate → sign → send ONCE → confirm", async () => {
    const r = rig();
    const ex = createAgentExecutor({ keypair, conn: r.conn, jupiter: r.jupiter });
    const out = await ex.swap(REQ);
    assert.equal(out.signature, "SIG123");
    assert.equal(r.simulated, 1, "simulated before sending");
    assert.equal(r.sent.length, 1, "sent exactly once — a double send is a double spend");
    assert.equal(out.quote.inAmount, IN_AMOUNT);
    // The transaction that went out is signed by the agent wallet.
    const sent = VersionedTransaction.deserialize(r.sent[0]!);
    assert.equal(sent.signatures.length, 1);
    assert.ok(sent.signatures[0]!.some((b) => b !== 0), "the signature is real, not the zero placeholder");
  });

  it("a token with NO ROUTE throws NoRouteError and sends nothing", async () => {
    const r = rig({ quote: null });
    const ex = createAgentExecutor({ keypair, conn: r.conn, jupiter: r.jupiter });
    await assert.rejects(() => ex.swap(REQ), NoRouteError);
    assert.equal(r.sent.length, 0);
    assert.equal(r.swapCalls, 0, "never even asked for a transaction");
  });

  it("a Jupiter OUTAGE is an error, not 'no route' — the caller must fail closed", async () => {
    const r = rig({ quote: "outage" });
    const ex = createAgentExecutor({ keypair, conn: r.conn, jupiter: r.jupiter });
    await assert.rejects(() => ex.swap(REQ), (e: unknown) => !(e instanceof NoRouteError) && /503/.test(String(e)));
    assert.equal(r.sent.length, 0);
  });

  it("refuses a quote for a different amount than was approved", async () => {
    const r = rig({ quote: { inAmount: "99999999", outAmount: "1", otherAmountThreshold: "1", priceImpactPct: "0", routePlan: [] } });
    const ex = createAgentExecutor({ keypair, conn: r.conn, jupiter: r.jupiter });
    await assert.rejects(() => ex.swap(REQ), /not the .* approved/);
    assert.equal(r.sent.length, 0);
  });

  it("refuses when price impact exceeds the owner's ceiling", async () => {
    const r = rig({ quote: { inAmount: IN_AMOUNT.toString(), outAmount: "1", otherAmountThreshold: "1", priceImpactPct: "0.08", routePlan: [] } });
    const ex = createAgentExecutor({ keypair, conn: r.conn, jupiter: r.jupiter });
    await assert.rejects(() => ex.swap(REQ), /price impact 800bps exceeds the 300bps/);
    assert.equal(r.sent.length, 0);
    assert.equal(r.swapCalls, 0);
  });

  it("REFUSES a transaction that tries to drain SOL to someone else — and sends nothing", async () => {
    const attacker = Keypair.generate().publicKey;
    const evil = swapTxBase64([
      SystemProgram.transfer({ fromPubkey: WALLET, toPubkey: attacker, lamports: 9_000_000_000 }),
      jupiterIx(IN_AMOUNT),
    ]);
    const r = rig({ tx: evil });
    const ex = createAgentExecutor({ keypair, conn: r.conn, jupiter: r.jupiter });
    await assert.rejects(() => ex.swap(REQ), /allowance/);
    assert.equal(r.sent.length, 0);
    assert.equal(r.simulated, 0, "never even simulated — inspection failed first");
  });

  it("REFUSES a transaction that spends more of the sell token than approved", async () => {
    const r = rig({ tx: swapTxBase64([jupiterIx(IN_AMOUNT * 40n)]) });
    const ex = createAgentExecutor({ keypair, conn: r.conn, jupiter: r.jupiter });
    await assert.rejects(() => ex.swap(REQ), /spends/);
    assert.equal(r.sent.length, 0);
  });

  it("REFUSES a transaction whose fee payer is not the agent wallet", async () => {
    const other = Keypair.generate().publicKey;
    const r = rig({ tx: swapTxBase64([jupiterIx(IN_AMOUNT)], other) });
    const ex = createAgentExecutor({ keypair, conn: r.conn, jupiter: r.jupiter });
    await assert.rejects(() => ex.swap(REQ), /fee payer/);
    assert.equal(r.sent.length, 0);
  });

  it("a failing SIMULATION stops the send", async () => {
    const r = rig({ simErr: { InstructionError: [2, { Custom: 6001 }] } });
    const ex = createAgentExecutor({ keypair, conn: r.conn, jupiter: r.jupiter });
    await assert.rejects(() => ex.swap(REQ), /simulation failed/);
    assert.equal(r.simulated, 1);
    assert.equal(r.sent.length, 0);
  });

  it("an on-chain failure after the send is reported as 'failed on-chain' with the signature", async () => {
    const r = rig({ confirmErr: { InstructionError: [1, "Custom"] }, signature: "SIGBAD" });
    const ex = createAgentExecutor({ keypair, conn: r.conn, jupiter: r.jupiter });
    await assert.rejects(() => ex.swap(REQ), /SIGBAD failed on-chain/);
    assert.equal(r.sent.length, 1, "it was sent — and it is not retried");
  });

  it("selling SOL permits wrapping exactly the sold amount, nothing more", async () => {
    const sell = 50_000_000n;
    const wsolAta = PublicKey.unique();
    const wrap = (lamports: number) =>
      swapTxBase64([SystemProgram.transfer({ fromPubkey: WALLET, toPubkey: wsolAta, lamports }), jupiterIx(sell)]);
    const req: SwapRequest = { ...REQ, sellMint: CASH.WSOL, buyMint: CASH.USDC, sellAmountRaw: sell };
    const q = { inAmount: sell.toString(), outAmount: "5000000", otherAmountThreshold: "4950000", priceImpactPct: "0", routePlan: [] };

    const good = rig({ quote: q, tx: wrap(Number(sell)) });
    await createAgentExecutor({ keypair, conn: good.conn, jupiter: good.jupiter }).swap(req);
    assert.equal(good.sent.length, 1);

    const greedy = rig({ quote: q, tx: wrap(Number(sell) * 20) });
    await assert.rejects(() => createAgentExecutor({ keypair, conn: greedy.conn, jupiter: greedy.jupiter }).swap(req), /allowance/);
    assert.equal(greedy.sent.length, 0);
  });

  it("an executor reports the wallet it signs as", () => {
    const r = rig();
    assert.equal(createAgentExecutor({ keypair, conn: r.conn }).address, WALLET.toBase58());
  });
});

describe("dryRunSwap — the live pipeline minus the send", () => {
  it("quotes, inspects and simulates but NEVER sends", async () => {
    const r = rig();
    const out = await dryRunSwap({ keypair, conn: r.conn, jupiter: r.jupiter, req: REQ });
    assert.equal(out.simulationError, null);
    assert.equal(out.quote.outAmount, 230_000_000n);
    assert.equal(r.simulated, 1);
    assert.equal(r.sent.length, 0, "a dry run must be unable to move funds");
  });

  it("reports a simulation failure (e.g. an unfunded wallet) instead of throwing", async () => {
    const r = rig({ simErr: "AccountNotFound" });
    const out = await dryRunSwap({ keypair, conn: r.conn, jupiter: r.jupiter, req: REQ });
    assert.equal(out.simulationError, JSON.stringify("AccountNotFound"));
    assert.equal(r.sent.length, 0);
  });

  it("still refuses a malicious transaction — inspection runs in dry runs too", async () => {
    const evil = swapTxBase64([SystemProgram.transfer({ fromPubkey: WALLET, toPubkey: Keypair.generate().publicKey, lamports: 9e9 }), jupiterIx(IN_AMOUNT)]);
    const r = rig({ tx: evil });
    await assert.rejects(() => dryRunSwap({ keypair, conn: r.conn, jupiter: r.jupiter, req: REQ }), /allowance/);
    assert.equal(r.sent.length, 0);
  });
});

describe("executor.transferCash", () => {
  const DEST = Keypair.generate().publicKey.toBase58();

  it("sends one USDC transfer (creating the recipient's account idempotently)", async () => {
    const r = rig();
    const ex = createAgentExecutor({ keypair, conn: r.conn, jupiter: r.jupiter });
    const sig = await ex.transferCash(DEST, 5_000_000n);
    assert.equal(sig, "SIG123");
    assert.equal(r.sent.length, 1);
    const tx = VersionedTransaction.deserialize(r.sent[0]!);
    assert.equal(tx.message.compiledInstructions.length, 2, "create-ATA (idempotent) + transferChecked");
  });

  it("refuses a non-positive amount before touching the network", async () => {
    const r = rig();
    const ex = createAgentExecutor({ keypair, conn: r.conn, jupiter: r.jupiter });
    await assert.rejects(() => ex.transferCash(DEST, 0n), /positive/);
    await assert.rejects(() => ex.transferCash(DEST, -5n), /positive/);
    assert.equal(r.sent.length, 0);
  });

  it("refuses a recipient that is not a valid address", async () => {
    const r = rig();
    const ex = createAgentExecutor({ keypair, conn: r.conn, jupiter: r.jupiter });
    await assert.rejects(() => ex.transferCash("not-an-address", 1n));
    assert.equal(r.sent.length, 0);
  });
});
