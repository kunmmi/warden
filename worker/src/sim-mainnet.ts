/**
 * Mainnet simulation harness — `npx tsx worker/src/sim-mainnet.ts`.
 *
 * Answers "would the live path work on the real network?" WITHOUT any funds and
 * WITHOUT any signature, by exploiting that Solana can simulate a transaction
 * with `sigVerify: false` against live state.
 *
 * It borrows the public address of an existing mainnet wallet that already holds
 * SOL and USDC, asks Jupiter to build real swaps FOR THAT ADDRESS, runs them
 * through warden's own inspector, then has the network simulate them and compares
 * the wallet's balances before and after. Nothing is signed (we do not have the
 * key), nothing is sent, and nobody's funds can move: a simulation only reports
 * what WOULD happen.
 *
 * What this proves, against real routes and real liquidity right now:
 *   - Jupiter builds a transaction our inspector accepts, for a funded wallet
 *   - that transaction actually executes (right accounts, compute budget, route)
 *   - the balance deltas match what the worker's cost-basis maths assumes:
 *       sell leg moves EXACTLY the approved amount, buy leg is >= the quoted floor,
 *       and SOL only moves by fees/rent unless SOL itself is being sold
 *
 * What it cannot prove: that sign → send → confirm lands. That path is covered by
 * the mocked executor tests plus `sim-devnet.ts` (a real send on devnet).
 */

import { ComputeBudgetProgram, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { CASH, STOCK_TOKENS, SOLANA_MAINNET } from "../../packages/core/src/index";
import { resolveConfig } from "./settings";
import { makeConnection, rpcUrlFor } from "./solana";
import { buildSwap, getQuote, verifySwapTransaction } from "./venues/jupiter";

const SYSTEM = SystemProgram.programId.toBase58();
const JUP = STOCK_TOKENS.find((t) => t.symbol === "JUP")!;
const BONK = STOCK_TOKENS.find((t) => t.symbol === "BONK")!;

interface Case {
  name: string;
  sell: string;
  buy: string;
  amount: bigint;
}

const CASES: Case[] = [
  { name: "buy SOL with 25 USDC", sell: CASH.USDC, buy: CASH.WSOL, amount: 25_000_000n },
  { name: "sell 0.25 SOL for USDC", sell: CASH.WSOL, buy: CASH.USDC, amount: 250_000_000n },
  { name: "buy JUP with 25 USDC", sell: CASH.USDC, buy: JUP.address, amount: 25_000_000n },
  { name: "buy BONK with 25 USDC", sell: CASH.USDC, buy: BONK.address, amount: 25_000_000n },
];

async function main(): Promise<number> {
  const cfg = resolveConfig();
  const conn = makeConnection(rpcUrlFor(SOLANA_MAINNET, cfg));
  const usdcMint = new PublicKey(CASH.USDC);

  // 1. Find a real, ordinary (system-owned, can pay fees) wallet that holds both
  //    SOL and USDC in its own associated token account. Heavy calls such as
  //    getTokenLargestAccounts are blocked on free RPCs, so we probe a short list
  //    of well-known public exchange wallets with cheap calls instead. Override
  //    with SIM_WALLET=<address> to use a specific one.
  console.log("finding a funded public wallet to borrow the address of…");
  const candidates = process.env.SIM_WALLET
    ? [process.env.SIM_WALLET]
    : [
        "5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9", // Binance
        "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM", // Binance
        "2ojv9BAiHUrvsm9gxDe7fJSzbNZSJcxZvf8dqmWGHG8S", // Binance
        "H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS", // Coinbase
        "GJRs4FwHtemZ5ZE9x3FNvJ8TMwitKTh21yxdRPqn7npE", // Coinbase
        "FWznbcNXWQuHTawe9RxvQ2LdCENssh12dsznf4RiouN5", // Kraken
        "AC5RDfQFmDS1deWZos921JfqscXdByf8BKHs5ACWjtW2", // Bybit
        "ASTyfSima4LLAdDgoFGkgqoKowG1LZFDr9fAQrg7iaJZ", // MEXC
      ];
  let wallet: PublicKey | null = null;
  for (const cand of candidates) {
    try {
      const pk = new PublicKey(cand);
      const info = await conn.getAccountInfo(pk);
      if (!info || info.owner.toBase58() !== SYSTEM) continue; // must be a plain wallet
      if (info.lamports < 3_000_000_000) continue; // needs >= 3 SOL
      const bal = await conn.getTokenAccountBalance(getAssociatedTokenAddressSync(usdcMint, pk)).catch(() => null);
      if (!bal || Number(bal.value.uiAmount ?? 0) < 1_000) continue; // needs >= $1000 USDC in its ATA
      wallet = pk;
      break;
    } catch {
      /* try the next candidate */
    }
  }
  if (!wallet) {
    console.error("none of the candidate wallets qualified (or the RPC is throttling) — set SIM_WALLET=<a funded address> or use a private RPC");
    return 2;
  }
  const W = wallet.toBase58();
  console.log(`borrowing address ${W} (read-only; we hold no key for it and sign nothing)\n`);

  let failures = 0;
  for (const c of CASES) {
    const line = (ok: boolean, msg: string) => console.log(`  ${ok ? "✓" : "✗"} ${msg}`);
    console.log(`▶ ${c.name}`);
    try {
      const quote = await getQuote({ inputMint: c.sell, outputMint: c.buy, amount: c.amount, slippageBps: 100 });
      if (!quote) {
        line(false, "no route");
        failures++;
        continue;
      }
      const built = await buildSwap(quote, W, {});
      const tx = await verifySwapTransaction(built.transaction, conn, {
        wallet: W,
        solSpendLamports: c.sell === CASH.WSOL ? quote.inAmount : 0n,
        quotedInAmount: quote.inAmount,
      });
      line(true, `inspector accepted the transaction (${quote.route.join(" → ")}, impact ${quote.priceImpactBps}bps)`);

      const sellAta = c.sell === CASH.WSOL ? null : getAssociatedTokenAddressSync(new PublicKey(c.sell), wallet);
      const buyAta = c.buy === CASH.WSOL ? null : getAssociatedTokenAddressSync(new PublicKey(c.buy), wallet);

      // A busy wallet's balances move between any two RPC reads, and public RPCs
      // cap simulateTransaction at 2 watched accounts. So: for each group of
      // accounts, run a NO-OP simulation and the swap simulation side by side
      // against the same state; the only difference between them is the swap.
      const noop = new VersionedTransaction(
        new TransactionMessage({
          payerKey: wallet,
          recentBlockhash: "11111111111111111111111111111111",
          instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000 })],
        }).compileToV0Message(),
      );
      const watchOpts = (addrs: PublicKey[]) => ({
        sigVerify: false,
        replaceRecentBlockhash: true,
        commitment: "confirmed" as const,
        accounts: { encoding: "base64" as const, addresses: addrs.map((k) => k.toBase58()) },
      });
      const pair = (addrs: PublicKey[]) =>
        Promise.all([
          conn.simulateTransaction(noop, watchOpts(addrs)),
          conn.simulateTransaction(tx as VersionedTransaction, watchOpts(addrs)),
        ]);
      const readAmount = (acct: { data: unknown } | null | undefined): bigint => {
        const b64 = Array.isArray(acct?.data) ? (acct!.data as string[])[0] : undefined;
        return b64 ? Buffer.from(b64, "base64").readBigUInt64LE(64) : 0n; // SPL token account: amount at offset 64
      };

      const tokenAtas = [sellAta, buyAta].filter((k): k is PublicKey => k !== null);
      const solGroup = tokenAtas.length === 2 ? [wallet] : [wallet, ...tokenAtas];
      const tokenGroup = tokenAtas.length === 2 ? tokenAtas : null;
      const [solPair, tokenPair] = await Promise.all([pair(solGroup), tokenGroup ? pair(tokenGroup) : Promise.resolve(null)]);

      const swapSim = solPair[1];
      if (swapSim.value.err) {
        line(false, `simulation FAILED: ${JSON.stringify(swapSim.value.err)} — ${(swapSim.value.logs ?? []).slice(-2).join(" | ")}`);
        failures++;
        continue;
      }
      line(true, `network simulation succeeded (${swapSim.value.unitsConsumed ?? "?"} compute units)`);

      // Token deltas: the account list for whichever simulation carried the ATAs.
      const tokenSims = tokenPair ?? solPair;
      const tokenBase = tokenSims[0].value.accounts ?? [];
      const tokenPost = tokenSims[1].value.accounts ?? [];
      const off = tokenPair ? 0 : 1; // in the SOL group the wallet is index 0
      const delta = (idx: number) => readAmount(tokenPost[off + idx]) - readAmount(tokenBase[off + idx]);
      const sellIdx = sellAta ? 0 : -1;
      const buyIdx = buyAta ? (sellAta ? 1 : 0) : -1;

      const solDelta = BigInt(solPair[1].value.accounts?.[0]?.lamports ?? 0) - BigInt(solPair[0].value.accounts?.[0]?.lamports ?? 0);
      const SLACK = 6_000_000n; // the inspector's rent allowance

      // Sell leg.
      if (sellAta) {
        const spent = -delta(sellIdx);
        const ok = spent === quote.inAmount;
        line(ok, `sell leg: ${c.sell === CASH.USDC ? "USDC" : "token"} spent ${spent} (approved ${quote.inAmount}) — must be EXACT`);
        if (!ok) failures++;
      } else {
        // Selling SOL: the wallet must not lose MORE than the sale plus rent. A
        // busy wallet's deposits can only make it lose less, so only the
        // downside is checkable here.
        const lost = -solDelta;
        const ok = lost <= quote.inAmount + SLACK;
        line(ok, `sell leg: SOL fell by at most ${lost <= 0n ? "0 (offset by unrelated deposits)" : lost} lamports (approved ${quote.inAmount} + ${SLACK} rent allowance)`);
        if (!ok) failures++;
      }
      // Buy leg.
      if (buyAta) {
        const got = delta(buyIdx);
        const ok = got >= quote.minOutAmount;
        line(ok, `buy leg: received ${got} (slippage floor ${quote.minOutAmount}, quoted ${quote.outAmount})`);
        if (!ok) failures++;
      } else {
        line(true, `buy leg: SOL side not asserted (a hot wallet's SOL moves by unrelated deposits; the USDC leg above is exact)`);
      }
      // A swap that neither sells nor buys SOL must not cost SOL beyond fees/rent.
      if (c.sell !== CASH.WSOL && c.buy !== CASH.WSOL) {
        const lost = -solDelta;
        const ok = lost < SLACK;
        line(ok, `SOL lost to fees/rent: ${lost <= 0n ? 0n : lost} lamports (limit ${SLACK})`);
        if (!ok) failures++;
      }
    } catch (e) {
      line(false, `error: ${e instanceof Error ? e.message : String(e)}`);
      failures++;
    }
    console.log("");
  }

  console.log(failures === 0 ? "ALL CHECKS PASSED — nothing was signed or sent." : `${failures} CHECK(S) FAILED — nothing was signed or sent.`);
  return failures === 0 ? 0 : 1;
}

main().then(
  (c) => process.exit(c),
  (e) => {
    console.error("sim failed:", e instanceof Error ? e.message : e);
    process.exit(1);
  },
);
