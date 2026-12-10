import {
  SOLANA_MAINNET,
  buildWall,
  type Address,
  type CustomToken,
  type GrantCaps,
  type StoredGrant,
} from "@warden/core";
import { agentFromMnemonic } from "./mnemonic";
import { isMock } from "@/net/api";

/**
 * Build a grant on the phone.
 *
 * WHAT A GRANT IS NOW. There is no smart account, no session key and no sealed
 * policy. A grant is the agent's capped hot wallet — one ed25519 keypair derived
 * from the recovery phrase — plus the caps, expiry and allowlists warden's own
 * policy code enforces before it signs anything. Nothing here is enforced
 * on-chain, and the screen that calls this says so. The real bound on loss is
 * how much USDC and SOL the owner sends to the wallet address.
 *
 * Because the wallet key IS the key the worker trades with, the StoredGrant
 * carries `secretKey`. It is stored in the phone's keychain (grantStore.ts) and
 * only handed to a worker the owner pointed this app at; nothing in this module
 * uploads it. The recovery phrase itself is never part of the grant.
 *
 * The caps, expiry and allowlist shaping come from `buildWall` in packages/core,
 * so the phone, the dashboard and the CLI produce the identical grant and cannot
 * drift apart.
 */

export type SignProgress = (step: string) => void;

export interface SignedGrant {
  grant: StoredGrant;
}

export async function signGrant(args: {
  mnemonic: string;
  caps: GrantCaps;
  extraTokens?: readonly CustomToken[];
  /** Addresses the agent may send USDC to. Empty/absent = it cannot transfer out at all. */
  withdrawalAddresses?: readonly Address[];
  /** SOLANA_MAINNET (default) or SOLANA_DEVNET. */
  chainId?: number;
  onProgress?: SignProgress;
}): Promise<SignedGrant> {
  // A DEMO BUILD MUST NOT MINT A FUNDABLE WALLET.
  //
  // `isMock` used to gate only what the screens DISPLAY — the feed and the
  // Telegram card. A demo build would otherwise derive a real mainnet address,
  // show the owner it, and then report a portfolio that was entirely invented.
  // Anyone who funded that address had put real money somewhere the app was
  // lying about, with one small chip as the only warning.
  //
  // The guard lives at the signing chokepoint rather than on the screen,
  // because the screen is reachable by deep link (`warden://onboarding/grant`)
  // and a UI-only check would be routed around rather than enforced.
  //
  // Deliberately NOT applied to recovery: exporting the key is the escape hatch,
  // and blocking it would strand anyone who reached this state before the guard
  // existed. Close the trap, keep the exit.
  if (isMock) {
    throw new Error(
      "This is a demo build — it reads generated data, so it will not create a real agent wallet. " +
        "Install a build configured for your own agent to do that.",
    );
  }

  const say = args.onProgress ?? (() => {});

  say("deriving your agent key");
  const agent = agentFromMnemonic(args.mnemonic);

  say("setting the caps");
  const wall = buildWall({
    caps: args.caps,
    options: { extraTokens: args.extraTokens, withdrawalAddresses: args.withdrawalAddresses },
  });

  return {
    grant: {
      wallet: agent.address,
      secretKey: agent.secretKeyBase58,
      ...wall,
      chainId: args.chainId ?? SOLANA_MAINNET,
    },
  };
}
