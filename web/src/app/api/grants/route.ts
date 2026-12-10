/**
 * The agent wallet — create it, restore it, read its status, kill it.
 *
 * There is no smart account and no session key. The agent is ONE ed25519
 * keypair, generated HERE on the server (Node) and written to
 * ~/.warden/grant.json (0600), which the worker reads. Nothing in this file
 * ever sends a secret key to the browser; the only route that does is the
 * explicit, user-triggered "export key" in /api/recover.
 *
 * HONEST SAFETY MODEL: the caps below are enforced by worker/src/policy.ts, in
 * the same process that holds the key — not by the chain. What bounds the loss
 * is how much you send to the address.
 *
 *   GET    → status + live balances (SOL, USDC, per-token) + worker heartbeat.
 *   POST   → { mode: "create" | "restore" | "rearm" | "renew" | "preview", … }
 *   DELETE → kill switch: archive grant.json, then remove it. The worker halts
 *            on its next tick. The archived copy keeps the key, so funds stay
 *            reachable.
 */

import { chmod, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { NextResponse } from "next/server";
import { homePaths, wardenHome } from "@/lib/home";
import { readGrantFile, readHeartbeat, readSettingsFile } from "@/lib/server-settings";
import { archiveCurrentGrant, listArchived, readArchivedGrant, type ArchivedWallet } from "@/lib/archive";
import { readWalletBalances, type WalletBalances } from "@/lib/balances";
import { generateKeypair, parseSecretKey, validateCaps, validateWithdrawalAddresses } from "@/lib/keys";
import {
  SOLANA_DEVNET,
  SOLANA_MAINNET,
  buildWall,
  isSolanaAddress,
  isValidCustomToken,
  type CustomToken,
  type StoredGrant,
} from "@warden/core";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const GRANT_FILE = homePaths.grant();

/** The grant as the browser may see it: everything EXCEPT the secret key. */
export type PublicGrant = Omit<StoredGrant, "secretKey">;

export interface AgentStatus {
  exists: boolean;
  grant?: PublicGrant;
  /** Raw-unit strings, or null when the RPC could not be read (see balancesError). */
  balances?: WalletBalances | null;
  balancesError?: string | null;
  workerAliveAt?: number | null;
  /** "paper" (simulated fills), "live" (signing), or "idle" — from the heartbeat. */
  mode?: "paper" | "live" | "idle" | null;
  /** Previously armed wallets still on disk (address only — never keys). */
  archived?: ArchivedWallet[];
}

/** Write grant.json atomically, owner-only (0600) — it holds the plaintext secret key. */
async function writeGrant(grant: StoredGrant): Promise<void> {
  await mkdir(wardenHome(), { recursive: true });
  const tmp = `${GRANT_FILE}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(grant, null, 2), { encoding: "utf8", mode: 0o600 });
  await chmod(tmp, 0o600).catch(() => {});
  await rename(tmp, GRANT_FILE);
  await chmod(GRANT_FILE, 0o600).catch(() => {});
}

const isChainId = (v: unknown): v is number => v === SOLANA_MAINNET || v === SOLANA_DEVNET;

const bad = (errors: string[], status = 400) => NextResponse.json({ errors }, { status });

export async function GET() {
  const grant = await readGrantFile();
  if (!grant || !isSolanaAddress(grant.wallet)) {
    return NextResponse.json({ exists: false, archived: await listArchived() } satisfies AgentStatus);
  }
  const settings = await readSettingsFile();
  const [{ balances, error }, hb, archived] = await Promise.all([
    readWalletBalances(grant.wallet, grant.chainId, settings),
    readHeartbeat(),
    listArchived(grant.wallet),
  ]);

  // Never echo key material to the browser.
  const { secretKey: _secret, ...publicGrant } = grant;

  const status: AgentStatus = {
    exists: true,
    grant: publicGrant,
    balances,
    balancesError: error,
    workerAliveAt: hb?.at ?? null,
    mode: hb?.mode ?? null,
    archived,
  };
  return NextResponse.json(status);
}

interface PostBody {
  mode?: unknown;
  chainId?: unknown;
  caps?: unknown;
  withdrawalAddresses?: unknown;
  secretKey?: unknown;
  wallet?: unknown;
  acknowledgeRisk?: unknown;
}

export async function POST(req: Request) {
  let body: PostBody;
  try {
    body = (await req.json()) as PostBody;
  } catch {
    return bad(["body is not JSON"]);
  }
  const mode = body.mode;
  if (mode !== "create" && mode !== "restore" && mode !== "rearm" && mode !== "renew" && mode !== "preview") {
    return bad(["mode must be create, restore, rearm, renew or preview"]);
  }

  const settings = await readSettingsFile();

  // ── resolve which keypair + chain this request is about ───────────────────
  let wallet: string;
  let secretKey: string;
  let chainId: number;
  let previous: StoredGrant | null = null;

  try {
    if (mode === "create") {
      ({ wallet, secretKey } = generateKeypair());
      chainId = body.chainId as number;
    } else if (mode === "restore" || mode === "preview") {
      ({ wallet, secretKey } = parseSecretKey(body.secretKey));
      chainId = body.chainId as number;
    } else if (mode === "rearm") {
      previous = await readArchivedGrant(body.wallet);
      if (!previous) return bad(["no archived wallet with that address on this machine"], 404);
      ({ wallet, secretKey } = parseSecretKey(previous.secretKey));
      chainId = isChainId(body.chainId) ? body.chainId : previous.chainId;
    } else {
      // renew: same wallet, fresh expiry (and optionally new caps)
      previous = await readGrantFile();
      if (!previous) return bad(["no active wallet to renew"], 404);
      ({ wallet, secretKey } = parseSecretKey(previous.secretKey));
      chainId = previous.chainId;
    }
  } catch (e) {
    return bad([e instanceof Error ? e.message : "invalid key"]);
  }
  if (!isChainId(chainId)) return bad(["chainId must be 101 (mainnet) or 103 (devnet)"]);

  // ── preview: read-only — which wallet is this key, and what is in it? ─────
  if (mode === "preview") {
    const { balances, error } = await readWalletBalances(wallet, chainId, settings);
    return NextResponse.json({ wallet, chainId, balances, balancesError: error });
  }

  // Mainnet is real money. The UI gates on a checkbox; enforce it here too so a
  // direct POST can't arm a mainnet wallet by accident.
  if (chainId === SOLANA_MAINNET && mode !== "renew" && body.acknowledgeRisk !== true) {
    return bad(["mainnet is real money: acknowledgeRisk must be true"]);
  }

  // ── caps + withdrawal addresses ───────────────────────────────────────────
  const capsIn = body.caps === undefined && previous ? previous.caps : body.caps;
  const capsRes = validateCaps(capsIn);
  if ("errors" in capsRes) return bad(capsRes.errors);

  const wdIn = body.withdrawalAddresses === undefined && previous ? previous.withdrawalAddresses : body.withdrawalAddresses;
  const wdRes = validateWithdrawalAddresses(wdIn, wallet);
  if ("errors" in wdRes) return bad(wdRes.errors);

  // Owner-added tokens ride along as a record of what this grant was made with.
  // (The worker's allowlist follows settings; see limitsFromGrant.)
  const extraTokens: CustomToken[] = (settings.customTokens ?? []).filter(isValidCustomToken);

  const sealed: StoredGrant = {
    wallet,
    secretKey,
    chainId,
    ...buildWall({ caps: capsRes.caps, options: { extraTokens, withdrawalAddresses: wdRes.addresses } }),
  };

  // Keep the outgoing wallet (and its key) before this one replaces it.
  await archiveCurrentGrant();
  await writeGrant(sealed);
  return NextResponse.json({ ok: true, wallet, chainId, expiresAt: sealed.expiresAt });
}

export async function DELETE() {
  // The kill switch stops the agent, NOT the wallet — archive it so the key
  // survives and the funds stay reachable.
  await archiveCurrentGrant();
  await rm(GRANT_FILE, { force: true });
  return NextResponse.json({ ok: true });
}
