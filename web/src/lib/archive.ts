/**
 * Server-only: the grant archive (~/.warden/grants/<wallet>.json).
 *
 * grant.json is a SINGLE slot, and it is the only on-disk copy of the agent's
 * secret key. Every wallet is copied here before grant.json is overwritten or
 * removed, so creating a new wallet or hitting the kill switch can never strand
 * funds in a wallet whose key was just deleted.
 */

import { chmod, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { homePaths } from "@/lib/home";
import { SOLANA_DEVNET, SOLANA_MAINNET, isSolanaAddress, type StoredGrant } from "@warden/core";

export interface ArchivedWallet {
  wallet: string;
  chainId: number;
}

/** Copy grant.json into the archive, keyed by wallet. Best-effort: never blocks arming. */
export async function archiveCurrentGrant(): Promise<void> {
  try {
    const raw = await readFile(homePaths.grant(), "utf8");
    const prev = JSON.parse(raw) as StoredGrant;
    // Path-traversal guard: the filename is built from this string, so it must be
    // a plausible base58 key and nothing else (no separators, no dots).
    if (!isSolanaAddress(prev?.wallet) || !prev.secretKey) return;
    const dir = homePaths.grantsArchive();
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const dst = path.join(dir, `${prev.wallet}.json`);
    await writeFile(dst, raw, { encoding: "utf8", mode: 0o600 });
    // The file holds a plaintext secret key — owner-only. chmod covers the
    // already-existed case, where writeFile's mode is ignored.
    await chmod(dst, 0o600).catch(() => {});
  } catch {
    // no grant.json yet, or unreadable — nothing worth keeping
  }
}

/** Read an archived grant by wallet address (guarded against path traversal). */
export async function readArchivedGrant(wallet: unknown): Promise<StoredGrant | null> {
  if (!isSolanaAddress(wallet)) return null;
  try {
    const g = JSON.parse(await readFile(path.join(homePaths.grantsArchive(), `${wallet}.json`), "utf8")) as StoredGrant;
    return g.wallet === wallet && typeof g.secretKey === "string" ? g : null;
  } catch {
    return null;
  }
}

/** Archived wallets (address + cluster only — never keys), optionally excluding the active one. */
export async function listArchived(exclude?: string): Promise<ArchivedWallet[]> {
  try {
    const out: ArchivedWallet[] = [];
    for (const f of await readdir(homePaths.grantsArchive())) {
      const wallet = f.replace(/\.json$/, "");
      if (!f.endsWith(".json") || !isSolanaAddress(wallet) || wallet === exclude) continue;
      const g = await readArchivedGrant(wallet);
      if (g) out.push({ wallet, chainId: g.chainId === SOLANA_DEVNET ? SOLANA_DEVNET : SOLANA_MAINNET });
    }
    return out;
  } catch {
    return [];
  }
}
