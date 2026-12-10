/**
 * Owner-run recovery for the agent's hot wallet — `warden recover …`.
 *
 *   tsx worker/src/recover-cli.ts export
 *       Prints the agent wallet's address and secret key so the owner can import
 *       it into Phantom / Solflare and move funds with a normal wallet.
 *
 *   tsx worker/src/recover-cli.ts sweep <destination> [--yes]
 *       Moves EVERY SPL token and then all remaining SOL to <destination>.
 *
 * Both are deliberately interactive. They move or expose the whole wallet, so
 * neither runs without an explicit typed confirmation (or --yes for scripted
 * use). Nothing here is reachable from the trading loop, Telegram, or the web
 * API: the agent can never trigger a sweep — only a human at a terminal can.
 *
 * `planSweep` is pure so the arithmetic that decides what gets sent where can be
 * tested without a network or a key.
 */

import { createInterface } from "node:readline/promises";
import {
  PublicKey,
  SystemProgram,
  TransactionMessage,
  type TransactionInstruction,
  VersionedTransaction,
  type Connection,
  type Keypair,
} from "@solana/web3.js";
import {
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import bs58 from "bs58";
import { chainForId, explorerTxUrl, isSolanaAddress, type StoredGrant } from "../../packages/core/src/index";
import { listRecoverableGrants } from "./grant";
import { resolveConfig } from "./settings";
import { keypairFromGrant, makeConnection, rpcUrlFor } from "./solana";

/** A token account that holds something worth moving. */
export interface SweepToken {
  mint: string;
  /** The token account itself (the wallet's ATA or any other account it owns). */
  account: string;
  amount: bigint;
  decimals: number;
  /** TOKEN_PROGRAM_ID or TOKEN_2022_PROGRAM_ID, as a base58 string. */
  programId: string;
}

export type SweepStep =
  | { kind: "token"; token: SweepToken }
  | { kind: "close"; token: SweepToken }
  | { kind: "sol" };

/** Lamports for one signature. Conservative: the real fee is 5000 and priority fees are not used here. */
export const SWEEP_FEE_LAMPORTS = 5_000n;

/**
 * Decide what to send. Token accounts first (largest value of rent comes back
 * when they are closed), SOL last so the fee for everything before it is still
 * covered. Zero-balance accounts are CLOSED, not skipped: they hold rent the
 * owner paid, and a sweep that leaves it behind is not a sweep.
 */
export function planSweep(tokens: readonly SweepToken[]): SweepStep[] {
  const steps: SweepStep[] = [];
  for (const t of tokens) {
    if (t.amount > 0n) steps.push({ kind: "token", token: t });
    steps.push({ kind: "close", token: t });
  }
  steps.push({ kind: "sol" });
  return steps;
}

/** SOL that can be sent once all fee-paying transactions are done: everything minus one last fee. */
export function finalSolAmount(lamports: bigint): bigint {
  return lamports > SWEEP_FEE_LAMPORTS ? lamports - SWEEP_FEE_LAMPORTS : 0n;
}

async function confirmTyped(word: string, prompt: string, assumeYes: boolean): Promise<boolean> {
  if (assumeYes) return true;
  if (!process.stdin.isTTY) {
    console.error("refusing to run without a terminal — re-run in an interactive shell, or pass --yes if you really mean it");
    return false;
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await rl.question(`${prompt}\nType ${word} to continue: `)).trim();
    return answer === word;
  } finally {
    rl.close();
  }
}

async function readTokenAccounts(conn: Connection, owner: PublicKey): Promise<SweepToken[]> {
  const out: SweepToken[] = [];
  for (const programId of [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]) {
    const res = await conn.getParsedTokenAccountsByOwner(owner, { programId });
    for (const { pubkey, account } of res.value) {
      const info = (account.data as { parsed?: { info?: { mint?: string; tokenAmount?: { amount?: string; decimals?: number } } } })
        .parsed?.info;
      if (!info?.mint || info.tokenAmount?.amount === undefined || info.tokenAmount.decimals === undefined) continue;
      out.push({
        mint: info.mint,
        account: pubkey.toBase58(),
        amount: BigInt(info.tokenAmount.amount),
        decimals: info.tokenAmount.decimals,
        programId: programId.toBase58(),
      });
    }
  }
  return out;
}

async function send(conn: Connection, payer: Keypair, ixs: TransactionInstruction[], chainId: number): Promise<string> {
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  const msg = new TransactionMessage({ payerKey: payer.publicKey, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message();
  const tx = new VersionedTransaction(msg);
  tx.sign([payer]);
  const sim = await conn.simulateTransaction(tx, { commitment: "confirmed", sigVerify: false });
  if (sim.value.err) throw new Error(`simulation failed: ${JSON.stringify(sim.value.err)}`);
  const signature = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 3 });
  const conf = await conn.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, "confirmed");
  if (conf.value.err) throw new Error(`transaction ${signature} failed on-chain: ${JSON.stringify(conf.value.err)}`);
  console.log(`  ✓ ${explorerTxUrl(chainId, signature)}`);
  return signature;
}

async function cmdExport(grant: StoredGrant, assumeYes: boolean): Promise<number> {
  console.log(`agent wallet: ${grant.wallet}  (${chainForId(grant.chainId).label})`);
  console.log("");
  console.log("The secret key controls ALL funds in this wallet. Anyone who sees it can spend them.");
  console.log("Do not paste it into chat, a screenshot, a ticket, or any website.");
  const ok = await confirmTyped("EXPORT", "", assumeYes);
  if (!ok) {
    console.log("cancelled — nothing was shown.");
    return 1;
  }
  const secret = bs58.decode(grant.secretKey);
  console.log("");
  console.log("secret key (base58 — Phantom: Add wallet → Import private key):");
  console.log(`  ${grant.secretKey}`);
  console.log("");
  console.log("secret key (JSON array — Solflare / solana CLI keypair file):");
  console.log(`  [${Array.from(secret).join(",")}]`);
  return 0;
}

async function cmdSweep(grant: StoredGrant, destination: string, assumeYes: boolean): Promise<number> {
  if (!isSolanaAddress(destination)) {
    console.error(`"${destination}" is not a valid Solana address.`);
    return 2;
  }
  if (destination === grant.wallet) {
    console.error("the destination is the agent wallet itself — nothing to do.");
    return 2;
  }
  const cfg = resolveConfig();
  const conn = makeConnection(rpcUrlFor(grant.chainId, cfg));
  const keypair = keypairFromGrant(grant);
  const dest = new PublicKey(destination);

  const [lamports, tokens] = await Promise.all([conn.getBalance(keypair.publicKey), readTokenAccounts(conn, keypair.publicKey)]);
  const steps = planSweep(tokens);

  console.log(`agent wallet : ${grant.wallet}  (${chainForId(grant.chainId).label})`);
  console.log(`destination  : ${destination}`);
  console.log(`SOL          : ${Number(lamports) / 1e9}`);
  for (const t of tokens) {
    console.log(`token        : ${t.mint}  ${t.amount > 0n ? Number(t.amount) / 10 ** t.decimals : "0 (empty account — will be closed to recover rent)"}`);
  }
  console.log("");
  console.log("This sends EVERYTHING above to the destination. Check the address character by character.");
  console.log("A mistyped address that is still valid sends the funds to a stranger, irreversibly.");
  if (!(await confirmTyped("SWEEP", "", assumeYes))) {
    console.log("cancelled — nothing was sent.");
    return 1;
  }

  for (const step of steps) {
    if (step.kind === "token") {
      const t = step.token;
      const mint = new PublicKey(t.mint);
      const programId = new PublicKey(t.programId);
      const toAta = getAssociatedTokenAddressSync(mint, dest, true, programId);
      console.log(`→ moving ${t.mint}`);
      await send(
        conn,
        keypair,
        [
          // Idempotent: creates the destination's account if missing, otherwise a no-op.
          createAssociatedTokenAccountIdempotentInstruction(keypair.publicKey, toAta, dest, mint, programId),
          createTransferCheckedInstruction(new PublicKey(t.account), mint, toAta, keypair.publicKey, t.amount, t.decimals, [], programId),
        ],
        grant.chainId,
      );
    } else if (step.kind === "close") {
      const t = step.token;
      console.log(`→ closing ${t.account} (rent returns to the wallet, then onward as SOL)`);
      await send(
        conn,
        keypair,
        [createCloseAccountInstruction(new PublicKey(t.account), keypair.publicKey, keypair.publicKey, [], new PublicKey(t.programId))],
        grant.chainId,
      );
    } else {
      const remaining = BigInt(await conn.getBalance(keypair.publicKey));
      const amount = finalSolAmount(remaining);
      if (amount <= 0n) {
        console.log("→ no SOL left to move");
        continue;
      }
      console.log(`→ moving ${Number(amount) / 1e9} SOL`);
      await send(conn, keypair, [SystemProgram.transfer({ fromPubkey: keypair.publicKey, toPubkey: dest, lamports: amount })], grant.chainId);
    }
  }
  console.log("");
  console.log("done. The agent wallet is empty; delete ~/.warden/grant.json (or use the dashboard kill switch) to retire it.");
  return 0;
}

async function main(): Promise<number> {
  const [cmd, ...rest] = process.argv.slice(2);
  const assumeYes = rest.includes("--yes");
  const walletFlag = rest.findIndex((a) => a === "--wallet");
  const wantWallet = walletFlag >= 0 ? rest[walletFlag + 1] : undefined;
  const args = rest.filter((a, i) => !a.startsWith("--") && !(walletFlag >= 0 && i === walletFlag + 1));

  // The active wallet first, then retired ones from ~/.warden/grants/. A killed
  // agent's key is archived, never deleted, precisely so this still works.
  const candidates = listRecoverableGrants();
  if (candidates.length === 0) {
    console.error("no agent wallet found (~/.warden/grant.json or ~/.warden/grants/). Nothing to recover.");
    return 1;
  }
  let grant = candidates[0]!;
  if (wantWallet) {
    const hit = candidates.find((g) => g.wallet === wantWallet);
    if (!hit) {
      console.error(`no wallet ${wantWallet} found. Known wallets:\n${candidates.map((g) => "  " + g.wallet).join("\n")}`);
      return 1;
    }
    grant = hit;
  } else if (candidates.length > 1) {
    console.error(
      `more than one wallet is recoverable — choose one with --wallet <address>:\n${candidates.map((g, i) => `  ${g.wallet}${i === 0 ? "  (newest)" : ""}`).join("\n")}`,
    );
    return 2;
  }
  if (cmd === "export") return cmdExport(grant, assumeYes);
  if (cmd === "sweep") {
    if (!args[0]) {
      console.error("usage: recover sweep <destination address> [--yes]");
      return 2;
    }
    return cmdSweep(grant, args[0], assumeYes);
  }
  console.error("usage: recover export [--wallet <address>] | recover sweep <destination address> [--wallet <address>] [--yes]");
  return 2;
}

// Only run when invoked directly — importing planSweep in a test must not start a prompt.
if (process.argv[1] && /recover-cli\.[cm]?[jt]s$/.test(process.argv[1].replace(/\\/g, "/"))) {
  main().then(
    (code) => process.exit(code),
    (e) => {
      console.error("recover failed:", e instanceof Error ? e.message : e);
      process.exit(1);
    },
  );
}

