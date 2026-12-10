/**
 * Solana RPC access: the connection, the agent's keypair, and balance reads.
 *
 * Reads return plain bigints in the token's own raw units. Nothing here knows
 * about prices or policy.
 */

import { Connection, Keypair, PublicKey, type Commitment } from "@solana/web3.js";
import bs58 from "bs58";
import {
  CASH,
  SOLANA_DEVNET,
  SOL_FEE_RESERVE_LAMPORTS,
  SOLANA_PROGRAMS,
  chainForId,
  type StoredGrant,
} from "../../packages/core/src/index";

export function makeConnection(url: string, commitment: Commitment = "confirmed"): Connection {
  return new Connection(url, { commitment });
}

/** The RPC url for a grant's cluster, honouring the owner's override. */
export function rpcUrlFor(chainId: number, overrides: { rpcMainnet?: string; rpcDevnet?: string }): string {
  const custom = chainId === SOLANA_DEVNET ? overrides.rpcDevnet : overrides.rpcMainnet;
  return custom && custom.trim() ? custom.trim() : chainForId(chainId).rpcUrl;
}

/**
 * Load the agent's signing keypair from a grant and PROVE it matches the
 * advertised wallet address. A mismatch means a corrupted or tampered grant file
 * — refuse rather than sign as a different account than the one being displayed
 * and funded.
 */
export function keypairFromGrant(grant: Pick<StoredGrant, "wallet" | "secretKey">): Keypair {
  let secret: Uint8Array;
  try {
    secret = bs58.decode(grant.secretKey);
  } catch {
    throw new Error("grant secretKey is not valid base58");
  }
  if (secret.length !== 64) throw new Error(`grant secretKey must be 64 bytes, got ${secret.length}`);
  const kp = Keypair.fromSecretKey(secret);
  if (kp.publicKey.toBase58() !== grant.wallet) {
    throw new Error("grant secretKey does not match its wallet address");
  }
  return kp;
}

/** Mint a fresh agent keypair. Returned as base58 strings, ready for a grant file. */
export function generateAgentKeypair(): { wallet: string; secretKey: string } {
  const kp = Keypair.generate();
  return { wallet: kp.publicKey.toBase58(), secretKey: bs58.encode(kp.secretKey) };
}

export interface AccountBalances {
  /** Native SOL in lamports. */
  lamports: bigint;
  /** USDC in the wallet (6dp raw units == USDG units). */
  cashUsdg: bigint;
  /** Raw balance per SPL mint (all token accounts of that mint summed). Includes cash and wSOL. */
  tokens: Map<string, bigint>;
}

/**
 * Read SOL + every SPL balance the wallet holds. Throws on RPC failure — an
 * unreadable wallet must not look like an empty one, because "empty" would read
 * as a 100% drawdown and trip the breaker on a transient hiccup.
 */
export async function readAccountBalances(conn: Connection, wallet: string): Promise<AccountBalances> {
  const owner = new PublicKey(wallet);
  const [lamports, classic, t22] = await Promise.all([
    conn.getBalance(owner),
    conn.getParsedTokenAccountsByOwner(owner, { programId: new PublicKey(SOLANA_PROGRAMS.token) }),
    conn.getParsedTokenAccountsByOwner(owner, { programId: new PublicKey(SOLANA_PROGRAMS.token2022) }),
  ]);

  const tokens = new Map<string, bigint>();
  for (const { account } of [...classic.value, ...t22.value]) {
    const info = (account.data as { parsed?: { info?: { mint?: string; tokenAmount?: { amount?: string } } } }).parsed
      ?.info;
    const mint = info?.mint;
    const amount = info?.tokenAmount?.amount;
    if (!mint || amount === undefined) continue;
    tokens.set(mint, (tokens.get(mint) ?? 0n) + BigInt(amount));
  }

  return { lamports: BigInt(lamports), cashUsdg: tokens.get(CASH.USDC) ?? 0n, tokens };
}

/**
 * SOL the agent may actually trade: lamports above the fee/rent reserve, plus
 * any already-wrapped SOL. The reserve is never traded away — a wallet with no
 * SOL for fees cannot sell anything, which strands every other position.
 */
export function tradableSolLamports(balances: AccountBalances): bigint {
  const free = balances.lamports > BigInt(SOL_FEE_RESERVE_LAMPORTS)
    ? balances.lamports - BigInt(SOL_FEE_RESERVE_LAMPORTS)
    : 0n;
  return free + (balances.tokens.get(CASH.WSOL) ?? 0n);
}
