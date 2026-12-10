#!/usr/bin/env -S npx tsx
/**
 * Re-signs a grant for the ALREADY-FUNDED demo account (same owner key ->
 * same smart account address, since address derives from owner+factory+index
 * only) — this is exactly the app's own "restore" flow. Uses the FIXED wall
 * (RATE_LIMIT_POLICY_WITH_RESET_CONTRACT). No faucet needed: reuses existing
 * testnet BNB.
 *
 * Run:
 *   npx tsx scripts/mint-real-grant.mts
 */
import { writeFileSync, readFileSync } from "node:fs";
import { createPublicClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createKernelAccount } from "@zerodev/sdk";
import { KERNEL_V3_3, getEntryPoint } from "@zerodev/sdk/constants";
import { signerToEcdsaValidator } from "@zerodev/ecdsa-validator";
import { serializePermissionAccount, toPermissionValidator } from "@zerodev/permissions";
import { toECDSASigner } from "@zerodev/permissions/signers";
import { generatePrivateKey, privateKeyToAccount as pkToAccount } from "viem/accounts";
import { buildWallPolicies, WALL_POLICY_FLAG, chainForId, bscTestnet } from "../packages/core/src/index.js";

async function main() {
  const existing = JSON.parse(readFileSync("C:/Users/kunmi!/.warden/grant.json", "utf8"));
  const ownerPrivateKey = existing.demoOwnerPrivateKey as `0x${string}`;

  const chain = chainForId(bscTestnet.id);
  const publicClient = createPublicClient({ chain, transport: http() }); // REAL chain, no override
  const entryPoint = getEntryPoint("0.7");
  const kernelVersion = KERNEL_V3_3;

  const ownerAccount = privateKeyToAccount(ownerPrivateKey);
  const ecdsaValidator = await signerToEcdsaValidator(publicClient, { signer: ownerAccount, entryPoint, kernelVersion });

  const sessionPrivateKey = generatePrivateKey();
  const sessionAccount = pkToAccount(sessionPrivateKey);
  const sessionSigner = await toECDSASigner({ signer: sessionAccount });

  const sudoOnlyAccount = await createKernelAccount(publicClient, { entryPoint, kernelVersion, plugins: { sudo: ecdsaValidator } });
  console.log(`re-derived smart account: ${sudoOnlyAccount.address}`);
  console.log(`matches existing funded account (${existing.smartAccount}): ${sudoOnlyAccount.address.toLowerCase() === existing.smartAccount.toLowerCase()}`);

  const { policies } = buildWallPolicies({
    caps: { perTradeUsdg: 50, dailyUsdg: 500, expiryDays: 14, maxDrawdownPct: 10, maxOpsPerDay: 48 },
    smartAccount: sudoOnlyAccount.address,
  });

  const permissionValidator = await toPermissionValidator(publicClient, {
    entryPoint,
    kernelVersion,
    signer: sessionSigner,
    policies,
    flag: WALL_POLICY_FLAG,
  });

  const account = await createKernelAccount(publicClient, {
    entryPoint,
    kernelVersion,
    plugins: { sudo: ecdsaValidator, regular: permissionValidator },
  });

  const serialized = await serializePermissionAccount(account, sessionPrivateKey);
  const grant = {
    smartAccount: account.address,
    owner: ownerAccount.address,
    sessionKeyAddress: sessionAccount.address,
    serialized,
    chainId: chain.id,
  };
  writeFileSync("C:/tmp/real-grant.json", JSON.stringify(grant, null, 2));
  console.log(`grant written to C:/tmp/real-grant.json`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
