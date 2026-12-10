"use client";

/**
 * Browser client for the agent wallet.
 *
 * There is nothing cryptographic in the browser any more: no wallet to connect,
 * no signing, no keys in localStorage. The keypair is generated and held by the
 * dashboard's own Node server (/api/grants) and written to ~/.warden/grant.json
 * for the worker. This file is just typed fetch wrappers.
 *
 * HONEST SAFETY MODEL: the caps are enforced by the worker's policy layer, not by
 * the chain. The amount you fund the wallet with is the most it can lose.
 */

import type { GrantCaps } from "@warden/core";
import type { AgentStatus } from "@/app/api/grants/route";

export type { GrantCaps, AgentStatus };

/** Devnet faucet — where users get practice SOL. */
export const FAUCET_URL = "https://faucet.solana.com";

/** Approximate SOL a funded agent should hold for fees and rent. */
export const RECOMMENDED_SOL = 0.05;

export interface WalletOptions {
  chainId: number;
  caps: GrantCaps;
  withdrawalAddresses?: string[];
  /** Required for mainnet: the user ticked the real-money acknowledgement. */
  acknowledgeRisk?: boolean;
}

export interface WalletPreview {
  wallet: string;
  chainId: number;
  balances: AgentStatus["balances"];
  balancesError?: string | null;
}

async function post<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as T & { errors?: string[]; error?: string };
  if (!res.ok) throw new Error(json.errors?.join(" · ") ?? json.error ?? `request failed (${res.status})`);
  return json;
}

export async function getStatus(): Promise<AgentStatus> {
  const res = await fetch("/api/grants", { cache: "no-store" });
  if (!res.ok) throw new Error(`status request failed (${res.status})`);
  return (await res.json()) as AgentStatus;
}

/** Generate a brand-new agent keypair server-side and arm it. The secret key is NOT returned. */
export function createAgentWallet(opts: WalletOptions): Promise<{ wallet: string }> {
  return post("/api/grants", { mode: "create", ...opts });
}

/** Re-arm a wallet from its exported base58 secret key (new machine, or after a discard). */
export function restoreAgentWallet(secretKey: string, opts: WalletOptions): Promise<{ wallet: string }> {
  return post("/api/grants", { mode: "restore", secretKey, ...opts });
}

/** Read-only: which wallet does this key control, and what is in it? Nothing is stored. */
export function previewKey(secretKey: string, chainId: number): Promise<WalletPreview> {
  return post("/api/grants", { mode: "preview", secretKey, chainId });
}

/** Re-arm a wallet that was archived by a kill switch or replaced by another. */
export function rearmArchived(wallet: string, opts: WalletOptions): Promise<{ wallet: string }> {
  return post("/api/grants", { mode: "rearm", wallet, ...opts });
}

/** Fresh expiry (and optionally new caps) for the SAME wallet. Moves nothing. */
export function renewGrant(caps?: GrantCaps): Promise<{ wallet: string; expiresAt: number }> {
  return post("/api/grants", { mode: "renew", caps });
}

/** Kill switch: stop the agent. The wallet's key is archived, not destroyed — funds stay reachable. */
export async function discardGrant(): Promise<void> {
  await fetch("/api/grants", { method: "DELETE" });
}

export interface KeyExport {
  wallet: string;
  secretKey: string;
  chainId: number;
  explorerUrl?: string;
}

/**
 * Explicit, user-triggered key export. Two steps: the first call makes the server
 * print a 6-digit code in its own terminal (`confirmRequired`); the second, with
 * that code, returns the key. See /api/recover for why.
 */
export async function requestKeyExport(
  opts: { wallet?: string; confirmCode?: string } = {},
): Promise<{ confirmRequired: true } | ({ confirmRequired?: false } & KeyExport)> {
  return post("/api/recover", { action: "export", ...opts });
}
