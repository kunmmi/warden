#!/usr/bin/env -S npx tsx
/**
 * Headless equivalent of web/src/lib/session.ts's mintGrant (browser-only,
 * uses localStorage) — mints a fresh owner+session key pair, signs a grant
 * against the just-fixed wall (RATE_LIMIT_POLICY_WITH_RESET_CONTRACT), and
 * writes it to a JSON file so probe-handleops.mts can load it.
 *
 * Run:
 *   npx tsx scripts/mint-test-grant.mts > /tmp/test-grant.json
 */
import { writeFileSync } from "node:fs";
import { createPublicClient, http } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createKernelAccount } from "@zerodev/sdk";
import { KERNEL_V3_3, getEntryPoint } from "@zerodev/sdk/constants";
import { signerToEcdsaValidator } from "@zerodev/ecdsa-validator";
import { serializePermissionAccount, toPermissionValidator } from "@zerodev/permissions";
import { toECDSASigner } from "@zerodev/permissions/signers";
import { buildWallPolicies, WALL_POLICY_FLAG, chainForId, bscTestnet } from "../packages/core/src/index.js";

async function main() {
  const chain = chainForId(bscTestnet.id);
  const publicClient = createPublicClient({ chain, transport: http() });
  const entryPoint = getEntryPoint("0.7");
  const kernelVersion = KERNEL_V3_3;

  const ownerPrivateKey = generatePrivateKey();
  const ownerAccount = privateKeyToAccount(ownerPrivateKey);

  const ecdsaValidator = await signerToEcdsaValidator(publicClient, { signer: ownerAccount, entryPoint, kernelVersion });
  const sessionPrivateKey = generatePrivateKey();
  const sessionAccount = privateKeyToAccount(sessionPrivateKey);
  const sessionSigner = await toECDSASigner({ signer: sessionAccount });

  const sudoOnlyAccount = await createKernelAccount(publicClient, { entryPoint, kernelVersion, plugins: { sudo: ecdsaValidator } });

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

  writeFileSync("/tmp/test-grant.json", JSON.stringify(grant, null, 2));
  console.error(`grant written to /tmp/test-grant.json — account ${account.address}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
