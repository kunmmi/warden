#!/usr/bin/env -S npx tsx
/**
 * SUBMITS a real UserOperation (testnet only) — the send-for-real follow-up
 * to scripts/probe-enable-step.mts.
 *
 * That read-only probe found that Kernel.validateUserOp() succeeds via a
 * direct eth_call with generous manually-set gas (5M verification / 3M call),
 * for the SAME enable-mode payload that fails with a bare "AA23 reverted 0x"
 * when sent through the bundler's normal path (which estimates its own gas
 * via eth_estimateUserOperationGas). This script tests the resulting
 * hypothesis directly: send the identical UserOp through the REAL bundler,
 * but with explicit gas limits — which makes viem's sendUserOperation skip
 * eth_estimateUserOperationGas entirely (see viem's prepareUserOperation.ts:
 * it only calls the bundler's estimator when callGasLimit/verificationGasLimit/
 * preVerificationGas are left undefined).
 *
 * If this LANDS: confirms the bundler's own gas estimate was the actual bug —
 * a real fix (a gas floor in worker/src/gas.ts or executor.ts), not an SDK/
 * Kernel/policy bug.
 * If this STILL reverts AA23: the direct eth_call's success was a red herring
 * (e.g. eth_call state differs from actual block-inclusion state, or the
 * bundler applies stricter ERC-4337 validation-phase rules an eth_call
 * doesn't), and we go back to debug_traceCall on the bundler's own rejected
 * op next.
 *
 * Run:
 *   npx tsx scripts/probe-enable-step-send.mts
 */

import { createPublicClient, http, encodeFunctionData, erc20Abi, type Hex } from "viem";
import { createKernelAccountClient } from "@zerodev/sdk";
import { getEntryPoint } from "@zerodev/sdk/constants";
import { chainForId, pimlicoBundlerUrl, CASH, PANCAKESWAP } from "../packages/core/src/index.js";
import { resolveConfig } from "../worker/src/settings.js";
import { loadGrantFile } from "../worker/src/grant.js";
import { deserializePermissionAccountWithWallFlag } from "../worker/src/executor.js";
import { userOpGasConfig } from "../worker/src/gas.js";

async function main() {
  const grant = loadGrantFile();
  if (!grant) {
    console.error("No grant found at ~/.warden/grant.json (or WARDEN_GRANT_FILE).");
    process.exit(1);
  }
  const cfg = resolveConfig();
  const chain = chainForId(grant.chainId);
  const rpcUrl = chain.id === 97 ? cfg.rpcTestnet : cfg.rpcMainnet;
  const bundlerUrl = cfg.bundlerUrl || (cfg.bundlerApiKey ? pimlicoBundlerUrl(grant.chainId, cfg.bundlerApiKey) : undefined);
  if (!bundlerUrl) {
    console.error("No bundler configured — need bundlerApiKey/bundlerUrl in ~/.warden/settings.json.");
    process.exit(1);
  }
  console.log(`chain ${grant.chainId} | account ${grant.smartAccount} | bundler ${bundlerUrl.replace(/apikey=.*/, "apikey=***")}`);

  const publicClient = createPublicClient({ chain, transport: http(rpcUrl) });
  const entryPoint = getEntryPoint("0.7");
  const account = await deserializePermissionAccountWithWallFlag(publicClient, entryPoint, grant.serialized);

  const client = createKernelAccountClient({
    account,
    chain,
    bundlerTransport: http(bundlerUrl),
    userOperation: userOpGasConfig(publicClient, bundlerUrl),
  });

  const callData = await account.encodeCalls([
    {
      to: CASH.USDT as Hex,
      value: 0n,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: "approve",
        args: [PANCAKESWAP.swapRouter as Hex, 1n],
      }),
    },
  ]);

  console.log("Sending with EXPLICIT gas limits (skips eth_estimateUserOperationGas entirely)…");
  try {
    const userOpHash = await client.sendUserOperation({
      callData,
      verificationGasLimit: 5_000_000n,
      callGasLimit: 3_000_000n,
      preVerificationGas: 200_000n,
    });
    console.log(`Submitted: ${userOpHash}`);
    console.log("Waiting for receipt…");
    const receipt = await client.waitForUserOperationReceipt({ hash: userOpHash });
    console.log(`success: ${receipt.success}`);
    console.log(`tx hash: ${receipt.receipt.transactionHash}`);
    if (!receipt.success) {
      console.log(`reason: ${(receipt as { reason?: string }).reason ?? "(bundler gave none)"}`);
    } else {
      console.log(`\n>>> LANDED. Gas estimation was the bug — see this script's header comment. <<<`);
    }
  } catch (err) {
    console.error("Send failed:", err instanceof Error ? err.message : err);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const cause = (err as any)?.cause ?? (err as any)?.details;
    if (cause) console.error("cause:", cause);
  }
}

main().catch((err) => {
  console.error("probe-enable-step-send failed unexpectedly:", err);
  process.exit(1);
});
