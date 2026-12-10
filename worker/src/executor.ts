/**
 * Agent executor — signs and sends approved intents from the agent's local
 * hot wallet.
 *
 * THIS MODULE MOVES REAL FUNDS. It is only ever constructed when the owner has
 * turned liveTradingEnabled on (worker/src/index.ts), and every swap runs the
 * same gauntlet, in order, failing closed at each step:
 *
 *   1. quote       — no route → refuse (a token with no way back is a trap)
 *   2. impact      — price impact above the owner's ceiling → refuse
 *   3. build       — Jupiter assembles the transaction
 *   4. inspect     — decode it and refuse anything a swap does not need
 *                    (verifySwapTransaction): foreign transfers, approvals,
 *                    unknown programs, a spend larger than the quote
 *   5. simulate    — the signed tx must execute cleanly against current state
 *   6. send+confirm— sent once; confirmed at "confirmed" commitment
 *
 * The caps in policy.ts run BEFORE this module is reached. They are the wall;
 * this is the door. See packages/core/src/wall.ts for what that wall is and is
 * not on Solana.
 */

import {
  PublicKey,
  TransactionMessage,
  VersionedTransaction,
  type Connection,
  type Keypair,
} from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { CASH, CASH_DECIMALS, type Address } from "../../packages/core/src/index";
import {
  buildSwap,
  getQuote,
  verifySwapTransaction,
  type JupiterOpts,
  type JupiterQuote,
} from "./venues/jupiter";

export class NoRouteError extends Error {
  constructor(sell: string, buy: string) {
    super(`no Jupiter route ${sell} → ${buy}`);
  }
}

export interface SwapRequest {
  sellMint: Address;
  buyMint: Address;
  sellAmountRaw: bigint;
  slippageBps: number;
  /** Refuse when the quote's price impact is worse than this. */
  maxPriceImpactBps: number;
  priorityFeeMicroLamports?: number;
}

export interface SwapOutcome {
  signature: string;
  quote: JupiterQuote;
}

export interface AgentExecutor {
  address: Address;
  swap(req: SwapRequest): Promise<SwapOutcome>;
  /** Send USDC to `to`. The caller must already have passed the withdrawal allowlist. */
  transferCash(to: Address, amountRaw: bigint): Promise<string>;
}

/**
 * Simulate, then send ONCE, then wait for confirmation. Exported so the exact
 * send path can be exercised on devnet (worker/src/sim-devnet.ts) with a plain
 * transfer, where real transactions cost nothing.
 *
 * Never retries a send: re-sending the same signed transaction is idempotent, but
 * building and sending a NEW one after an ambiguous failure could double-spend.
 */
export async function sendAndConfirmTx(
  conn: Pick<Connection, "simulateTransaction" | "sendRawTransaction" | "confirmTransaction" | "getLatestBlockhash">,
  tx: VersionedTransaction,
  lastValidBlockHeight: number,
): Promise<string> {
  const sim = await conn.simulateTransaction(tx, { commitment: "confirmed", sigVerify: false });
  if (sim.value.err) {
    const tail = (sim.value.logs ?? []).slice(-3).join(" | ");
    throw new Error(`simulation failed: ${JSON.stringify(sim.value.err)} ${tail}`);
  }
  const signature = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 3 });
  const blockhash = tx.message.recentBlockhash;
  const lastValid = lastValidBlockHeight || (await conn.getLatestBlockhash("confirmed")).lastValidBlockHeight;
  const conf = await conn.confirmTransaction({ signature, blockhash, lastValidBlockHeight: lastValid }, "confirmed");
  if (conf.value.err) throw new Error(`transaction ${signature} failed on-chain: ${JSON.stringify(conf.value.err)}`);
  return signature;
}

export function createAgentExecutor(args: {
  keypair: Keypair;
  conn: Connection;
  jupiter?: JupiterOpts;
}): AgentExecutor {
  const { keypair, conn } = args;
  const wallet = keypair.publicKey.toBase58();
  const sendAndConfirm = (tx: VersionedTransaction, lastValidBlockHeight: number) =>
    sendAndConfirmTx(conn, tx, lastValidBlockHeight);

  return {
    address: wallet,

    async swap(req) {
      const quote = await getQuote(
        { inputMint: req.sellMint, outputMint: req.buyMint, amount: req.sellAmountRaw, slippageBps: req.slippageBps },
        args.jupiter,
      );
      if (!quote) throw new NoRouteError(req.sellMint, req.buyMint);
      if (quote.inAmount !== req.sellAmountRaw) {
        throw new Error(`quote is for ${quote.inAmount}, not the ${req.sellAmountRaw} approved`);
      }
      if (quote.priceImpactBps > req.maxPriceImpactBps) {
        throw new Error(`price impact ${quote.priceImpactBps}bps exceeds the ${req.maxPriceImpactBps}bps ceiling`);
      }

      const built = await buildSwap(quote, wallet, { priorityFeeMicroLamports: req.priorityFeeMicroLamports }, args.jupiter);
      const tx = await verifySwapTransaction(built.transaction, conn, {
        wallet,
        // Selling SOL is the only case where native lamports legitimately leave
        // via a System transfer (they are wrapped into a temporary wSOL account).
        solSpendLamports: req.sellMint === CASH.WSOL ? quote.inAmount : 0n,
        quotedInAmount: quote.inAmount,
      });
      tx.sign([keypair]);
      const signature = await sendAndConfirm(tx, built.lastValidBlockHeight);
      return { signature, quote };
    },

    async transferCash(to, amountRaw) {
      if (amountRaw <= 0n) throw new Error("transfer amount must be positive");
      const dest = new PublicKey(to);
      const mint = new PublicKey(CASH.USDC);
      const fromAta = getAssociatedTokenAddressSync(mint, keypair.publicKey);
      const toAta = getAssociatedTokenAddressSync(mint, dest, true);
      const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
      const msg = new TransactionMessage({
        payerKey: keypair.publicKey,
        recentBlockhash: blockhash,
        instructions: [
          // Idempotent: creates the recipient's USDC account if missing, no-op otherwise.
          createAssociatedTokenAccountIdempotentInstruction(keypair.publicKey, toAta, dest, mint),
          createTransferCheckedInstruction(fromAta, mint, toAta, keypair.publicKey, amountRaw, CASH_DECIMALS),
        ],
      }).compileToV0Message();
      const tx = new VersionedTransaction(msg);
      tx.sign([keypair]);
      return sendAndConfirm(tx, lastValidBlockHeight);
    },
  };
}


/**
 * The live pipeline up to — and NOT including — the send. A real quote, a real
 * built transaction, the full inspection, and an on-chain simulation; then it
 * stops. Used by `--selftest` so the whole path can be exercised against an
 * unfunded wallet with zero risk. Nothing here can move funds: the transaction
 * is signed locally only to satisfy the simulator and is then discarded.
 */
export async function dryRunSwap(args: {
  keypair: Keypair;
  conn: Connection;
  jupiter?: JupiterOpts;
  req: SwapRequest;
}): Promise<{ quote: JupiterQuote; simulationError: string | null }> {
  const { keypair, conn, req } = args;
  const wallet = keypair.publicKey.toBase58();
  const quote = await getQuote(
    { inputMint: req.sellMint, outputMint: req.buyMint, amount: req.sellAmountRaw, slippageBps: req.slippageBps },
    args.jupiter,
  );
  if (!quote) throw new NoRouteError(req.sellMint, req.buyMint);
  const built = await buildSwap(quote, wallet, { priorityFeeMicroLamports: req.priorityFeeMicroLamports }, args.jupiter);
  const tx = await verifySwapTransaction(built.transaction, conn, {
    wallet,
    solSpendLamports: req.sellMint === CASH.WSOL ? quote.inAmount : 0n,
    quotedInAmount: quote.inAmount,
  });
  tx.sign([keypair]);
  const sim = await conn.simulateTransaction(tx, { commitment: "confirmed", sigVerify: false });
  return { quote, simulationError: sim.value.err ? JSON.stringify(sim.value.err) : null };
}
