/**
 * Recover funds — on Solana that is just: export the agent's key.
 *
 * The agent wallet is a plain ed25519 keypair, so there is nothing to "sweep"
 * through a bundler and no owner/session split. Whoever holds the secret key
 * controls every token in the wallet — import it into Phantom or Solflare and the
 * funds are right there. This route hands that key to the owner, on request.
 *
 * It is the ONLY route that ever returns key material to the browser, and the
 * dashboard has no login. The default bind is 127.0.0.1, but WARDEN_HOST=0.0.0.0
 * is a supported opt-in (phone/LAN access), so network reachability alone must
 * never be enough to read the key. Hence the CONFIRMATION CODE: the first export
 * request prints a one-time 6-digit code to THIS PROCESS'S OWN STDOUT (the
 * terminal running `warden start` / `npm run dev:web`) — never served over HTTP —
 * and only a resubmit carrying that code returns the key. Someone who can merely
 * reach port 3100 cannot see the terminal.
 *
 *   GET                              → context: active wallet, archived wallets (addresses only)
 *   POST {action:"export"}           → first call: prints the code, returns confirmRequired
 *   POST {action:"export", confirmCode} → returns { wallet, secretKey, chainId, … }
 *   POST {…, wallet}                 → export an ARCHIVED wallet (killed / replaced) instead
 */

import { randomInt, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { listArchived, readArchivedGrant } from "@/lib/archive";
import { readGrantFile } from "@/lib/server-settings";
import { explorerAddressUrl, isSolanaAddress, type StoredGrant } from "@warden/core";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CODE_TTL_MS = 2 * 60 * 1000;
const MAX_ATTEMPTS = 5;

interface Pending {
  code: string;
  wallet: string;
  expiresAt: number;
  attempts: number;
}
// Single slot, in process memory: this app is single-tenant, and a restart
// clearing a pending code is the safe default. globalThis survives dev HMR.
const g = globalThis as { __wardenExportPending?: Pending | null };

/** Never served over HTTP — that is the point. */
function printCode(code: string, wallet: string): void {
  console.log(
    `\n➳ KEY EXPORT CONFIRMATION NEEDED\n  Someone asked to reveal the secret key of agent wallet ${wallet}.\n  If that's you, enter this code in the dashboard: ${code}\n  (expires in 2 minutes — if you didn't ask for this, ignore it and move the funds to a fresh wallet)\n`,
  );
}

const codesMatch = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });

export async function GET() {
  const grant = await readGrantFile();
  const active = grant && isSolanaAddress(grant.wallet) ? grant : null;
  return NextResponse.json({
    hasStoredKey: !!active && typeof active.secretKey === "string",
    wallet: active?.wallet,
    chainId: active?.chainId,
    explorerUrl: active ? explorerAddressUrl(active.chainId, active.wallet) : undefined,
    archived: await listArchived(active?.wallet),
  });
}

export async function POST(req: Request) {
  let body: { action?: unknown; wallet?: unknown; confirmCode?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return fail("body is not JSON");
  }
  if (body.action !== "export") return fail('action must be "export"');

  // Which wallet: an archived one by address (guarded), else the active grant.
  let grant: StoredGrant | null;
  if (body.wallet !== undefined && body.wallet !== null && body.wallet !== "") {
    grant = await readArchivedGrant(body.wallet);
    if (!grant) return fail("no archived wallet with that address on this machine", 404);
  } else {
    grant = await readGrantFile();
    if (!grant || !isSolanaAddress(grant.wallet) || !grant.secretKey) {
      return fail("no active agent wallet on this machine — restore one from its key, or pick an archived wallet", 404);
    }
  }

  const code = typeof body.confirmCode === "string" ? body.confirmCode.trim() : "";
  const pending = g.__wardenExportPending ?? null;

  if (!code) {
    const fresh = String(randomInt(0, 1_000_000)).padStart(6, "0");
    g.__wardenExportPending = { code: fresh, wallet: grant.wallet, expiresAt: Date.now() + CODE_TTL_MS, attempts: 0 };
    printCode(fresh, grant.wallet);
    return NextResponse.json({ confirmRequired: true, expiresInSec: CODE_TTL_MS / 1000 });
  }

  if (!pending || pending.wallet !== grant.wallet || Date.now() > pending.expiresAt) {
    g.__wardenExportPending = null;
    return fail("that code expired or was never issued for this wallet — request a new one", 403);
  }
  pending.attempts += 1;
  if (pending.attempts > MAX_ATTEMPTS) {
    g.__wardenExportPending = null;
    return fail("too many wrong codes — request a new one", 429);
  }
  if (!codesMatch(code, pending.code)) return fail("wrong code", 403);

  g.__wardenExportPending = null; // single use
  return NextResponse.json(
    {
      wallet: grant.wallet,
      secretKey: grant.secretKey,
      chainId: grant.chainId,
      explorerUrl: explorerAddressUrl(grant.chainId, grant.wallet),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
