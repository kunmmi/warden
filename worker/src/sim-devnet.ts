/**
 * Devnet send test — `npx tsx worker/src/sim-devnet.ts`.
 *
 * Jupiter has no devnet market, so a swap cannot be sent there. But the part of
 * the live path that has only ever run against mocks is the LAST step — sign,
 * send, confirm — and that step is identical for any transaction. This drives
 * warden's own `sendAndConfirmTx` (the function the live executor calls) with a
 * plain SOL transfer on devnet, using free faucet SOL and a throwaway key.
 *
 * It sends real transactions, but only on devnet with test SOL that has no value.
 * It refuses to run against anything but devnet.
 */

import { Keypair, SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { SOLANA_DEVNET } from "../../packages/core/src/index";
import { sendAndConfirmTx } from "./executor";
import { makeConnection, rpcUrlFor } from "./solana";

async function main(): Promise<number> {
  const url = rpcUrlFor(SOLANA_DEVNET, {});
  if (!/devnet/.test(url)) {
    console.error(`refusing to run: ${url} is not a devnet endpoint`);
    return 2;
  }
  const conn = makeConnection(url);
  const payer = Keypair.generate();
  const dest = Keypair.generate().publicKey;
  console.log(`throwaway devnet wallet ${payer.publicKey.toBase58()}`);

  let ok = true;
  const check = (pass: boolean, msg: string) => {
    console.log(`  ${pass ? "✓" : "✗"} ${msg}`);
    if (!pass) ok = false;
  };

  console.log("▶ fund from the devnet faucet");
  // Devnet faucets are shared and rate-limited, so ask for less each time and back off.
  let funded = 0;
  for (const sol of [1, 0.5, 0.2, 0.1]) {
    try {
      const sig = await conn.requestAirdrop(payer.publicKey, Math.round(sol * 1_000_000_000));
      const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
      await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
      funded = Math.round(sol * 1_000_000_000);
      break;
    } catch (e) {
      console.log(`  faucet said no for ${sol} SOL (${e instanceof Error ? e.message.slice(-40) : e}) — backing off`);
      await new Promise((r) => setTimeout(r, 6_000));
    }
  }
  if (!funded) {
    console.error("  the devnet faucet is unavailable right now — try again later, or fund the wallet above at https://faucet.solana.com and re-run");
    return 3;
  }
  check((await conn.getBalance(payer.publicKey)) === funded, `wallet funded with ${funded / 1e9} devnet SOL`);

  const build = async (lamports: number, fee = payer): Promise<{ tx: VersionedTransaction; lastValid: number }> => {
    const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
    const msg = new TransactionMessage({
      payerKey: fee.publicKey,
      recentBlockhash: blockhash,
      instructions: [SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: dest, lamports })],
    }).compileToV0Message();
    const tx = new VersionedTransaction(msg);
    tx.sign([payer]);
    return { tx, lastValid: lastValidBlockHeight };
  };

  console.log("▶ happy path: simulate → send once → confirm");
  const before = await conn.getBalance(dest);
  const good = await build(10_000_000);
  const sig = await sendAndConfirmTx(conn, good.tx, good.lastValid);
  check(typeof sig === "string" && sig.length > 40, `confirmed, signature ${sig.slice(0, 16)}…`);
  const after = await conn.getBalance(dest);
  check(after - before === 10_000_000, `destination received exactly 10000000 lamports (got ${after - before})`);
  const status = await conn.getSignatureStatuses([sig]);
  check(status.value[0]?.confirmationStatus === "confirmed" || status.value[0]?.confirmationStatus === "finalized", "network reports the signature as confirmed");

  console.log("▶ a transaction that would fail is stopped by the simulation and NEVER sent");
  const balBefore = await conn.getBalance(payer.publicKey);
  const bad = await build(funded * 10); // far more than the wallet holds
  let refused = "";
  try {
    await sendAndConfirmTx(conn, bad.tx, bad.lastValid);
  } catch (e) {
    refused = e instanceof Error ? e.message : String(e);
  }
  check(/simulation failed/.test(refused), `refused before sending: ${refused.slice(0, 90)}`);
  check((await conn.getBalance(payer.publicKey)) === balBefore, "balance unchanged — nothing was charged, nothing was sent");

  console.log(ok ? "\nALL CHECKS PASSED — real devnet transactions only, no real funds." : "\nSOME CHECKS FAILED");
  return ok ? 0 : 1;
}

main().then(
  (c) => process.exit(c),
  (e) => {
    console.error("sim failed:", e instanceof Error ? e.message : e);
    process.exit(1);
  },
);
