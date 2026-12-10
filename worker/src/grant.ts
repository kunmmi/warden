import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { isSolanaAddress, type StoredGrant } from "../../packages/core/src/index";
import { homePaths, wardenHome } from "./home";

/** Reads the grant handoff written by web's /api/grants (~/.warden/grant.json). */
export function loadGrantFile(): StoredGrant | null {
  const file = process.env.WARDEN_GRANT_FILE ?? homePaths.grant();
  try {
    const grant = JSON.parse(readFileSync(file, "utf8")) as StoredGrant;
    if (!grant.secretKey || !isSolanaAddress(grant.wallet)) return null;
    return grant;
  } catch {
    return null;
  }
}

/** Where retired wallets are kept: ~/.warden/grants/<wallet>.json (mode 0600). */
export function grantArchiveDir(): string {
  return path.join(wardenHome(), "grants");
}

/**
 * Retire the active grant WITHOUT destroying the key.
 *
 * grant.json holds the only copy of the agent wallet's secret key. On the EVM
 * chain this project came from, killing an agent left the funds in a smart
 * account the owner could still reach with their own separate key. Here there is
 * no second key: deleting the file would orphan whatever the wallet holds. So
 * "kill" means MOVE it to the archive — the agent stops (no grant.json), and the
 * owner can still export the key or run `warden recover` against the archive.
 *
 * The archive copy is verified before the original is removed, so a failed copy
 * can never turn into a lost key. Returns the archive path.
 */
export function archiveGrant(): { ok: true; archivedTo: string } | { ok: false; reason: string } {
  const grant = loadGrantFile();
  if (!grant) return { ok: false, reason: "no grant" };
  const src = process.env.WARDEN_GRANT_FILE ?? homePaths.grant();
  try {
    const dir = grantArchiveDir();
    mkdirSync(dir, { recursive: true });
    // The wallet is base58 and validated above, so it is safe as a file name.
    const dst = path.join(dir, `${grant.wallet}.json`);
    copyFileSync(src, dst);
    try {
      chmodSync(dst, 0o600);
    } catch {
      /* non-POSIX — best effort */
    }
    // Trust but verify: only delete the original once the copy reads back identically.
    const back = JSON.parse(readFileSync(dst, "utf8")) as StoredGrant;
    if (back.wallet !== grant.wallet || back.secretKey !== grant.secretKey) {
      return { ok: false, reason: "archive copy did not verify — grant left in place" };
    }
    rmSync(src, { force: true });
    return { ok: true, archivedTo: dst };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}

/** Every grant the owner could recover: the active one plus the archive. Newest-first by grantedAt. */
export function listRecoverableGrants(): StoredGrant[] {
  const out: StoredGrant[] = [];
  const active = loadGrantFile();
  if (active) out.push(active);
  const dir = grantArchiveDir();
  if (existsSync(dir)) {
    for (const f of readdirSync(dir)) {
      if (!f.endsWith(".json")) continue;
      try {
        const g = JSON.parse(readFileSync(path.join(dir, f), "utf8")) as StoredGrant;
        if (g.secretKey && isSolanaAddress(g.wallet) && !out.some((o) => o.wallet === g.wallet)) out.push(g);
      } catch {
        /* a corrupt archive entry must not hide the others */
      }
    }
  }
  return out.sort((a, b) => (b.grantedAt ?? 0) - (a.grantedAt ?? 0));
}
