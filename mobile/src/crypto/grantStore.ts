import * as SecureStore from "expo-secure-store";
import { isSolanaAddress, type StoredGrant } from "@warden/core";

/**
 * Where the grant lives on the phone.
 *
 * SecureStore rather than AsyncStorage, because the grant carries `secretKey` —
 * the hot wallet's key, the same key the recovery phrase derives. Anyone who
 * reads it can spend whatever the wallet holds, so it belongs in the keychain,
 * not in a plain file any process with disk access can read.
 *
 * Kept separate from keystore.ts on purpose: that file guards the recovery
 * phrase, the one thing that can always re-derive this key. This one holds a
 * replaceable copy — if it goes missing the owner simply derives it again from
 * the phrase. Mixing the two would invite treating them as equally serious.
 */

const GRANT_KEY = "warden.grant.v2";

const OPTS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

export async function saveGrant(grant: StoredGrant): Promise<void> {
  await SecureStore.setItemAsync(GRANT_KEY, JSON.stringify(grant), OPTS);
}

export async function readGrant(): Promise<StoredGrant | null> {
  const raw = await SecureStore.getItemAsync(GRANT_KEY, OPTS).catch(() => null);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as StoredGrant;
    // A grant without these is not usable, and a half-written one should read as
    // absent rather than crash the screen that depends on it.
    return parsed?.secretKey && isSolanaAddress(parsed?.wallet) ? parsed : null;
  } catch {
    return null;
  }
}

export async function clearGrant(): Promise<void> {
  await SecureStore.deleteItemAsync(GRANT_KEY, OPTS).catch(() => {});
}

/** Seconds until this grant expires. Negative once it already has. */
export function secondsLeft(grant: { expiresAt: number }): number {
  return grant.expiresAt - Math.floor(Date.now() / 1000);
}
