/**
 * Server-only: read ~/.warden/settings.json / grant.json / heartbeat.json.
 * Never import from a client component — these hold secrets.
 */

import { readFile } from "node:fs/promises";
import type { StoredGrant, WardenSettings } from "@warden/core";
import { homePaths } from "@/lib/home";

async function readJson<T>(file: string): Promise<T | null> {
  try {
    // BOM-strip: hand-edited or PowerShell-written files may carry a UTF-8 BOM.
    return JSON.parse((await readFile(file, "utf8")).replace(/^﻿/, "")) as T;
  } catch {
    return null;
  }
}

export async function readSettingsFile(): Promise<WardenSettings> {
  return (await readJson<WardenSettings>(homePaths.settings())) ?? {};
}

export async function readGrantFile(): Promise<StoredGrant | null> {
  return readJson<StoredGrant>(homePaths.grant());
}

export interface Heartbeat {
  at: number;
  /** The Solana slot the worker last saw (the key is `block` for historical reasons). */
  block?: string;
  mode?: "paper" | "live" | "idle";
}

export async function readHeartbeat(): Promise<Heartbeat | null> {
  return readJson<Heartbeat>(homePaths.heartbeat());
}
