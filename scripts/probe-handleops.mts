#!/usr/bin/env -S npx tsx
/**
 * CORRECTION #2 to the enable-step diagnostics.
 *
 * probe-simulate-validation.mts's opcode trace revealed the deployed
 * EntryPoint at 0x0000...da032 on BSC testnet does NOT implement
 * simulateValidation() at all — its dispatcher only matches a handful of
 * selectors, and calling an unmatched one produces the SAME bare empty `0x`
 * revert we'd been chasing, purely by coincidence (Solidity's default
 * no-match fallback). That "reproduction independent of Pimlico" was a false
 * positive — it never touched Kernel or the factory (0 nested calls, only
 * ~97k gas, 111 opcodes, all at depth 1).
 *
 * handleOps() definitely exists on this contract — real UserOps (the sudo-
 * only deploy documented in docs/PROGRESS.md) already went through it. Using
 * eth_call + debug_traceCall against handleOps (state changes are discarded
 * after an eth_call, so this is still read-only / safe) is the correct way
 * to get the real nested call tree: factory deploy -> Kernel initialize ->
 * policy onInstall x3 -> validateUserOp.
 *
 * Run against the anvil fork from probe-simulate-validation.mts's setup:
 *   PROBE_RPC_URL=http://127.0.0.1:8546 npx tsx scripts/probe-handleops.mts
 */

import { createPublicClient, http, encodeFunctionData, erc20Abi, type Hex } from "viem";
import { getUserOperationHash, toPackedUserOperation, type UserOperation } from "viem/account-abstraction";
import { getEntryPoint } from "@zerodev/sdk/constants";
import { chainForId, CASH, PANCAKESWAP } from "../packages/core/src/index.js";
import { loadGrantFile } from "../worker/src/grant.js";
import { deserializePermissionAccountWithWallFlag } from "../worker/src/executor.js";

const HANDLE_OPS_ABI = [
  {
    type: "function",
    name: "handleOps",
    stateMutability: "nonpayable",
    inputs: [
      {
        name: "ops",
        type: "tuple[]",
        components: [
          { name: "sender", type: "address" },
          { name: "nonce", type: "uint256" },
          { name: "initCode", type: "bytes" },
          { name: "callData", type: "bytes" },
          { name: "accountGasLimits", type: "bytes32" },
          { name: "preVerificationGas", type: "uint256" },
          { name: "gasFees", type: "bytes32" },
          { name: "paymasterAndData", type: "bytes" },
          { name: "signature", type: "bytes" },
        ],
      },
      { name: "beneficiary", type: "address" },
    ],
    outputs: [],
  },
] as const;

async function main() {
  const grant = loadGrantFile();
  if (!grant) {
    console.error("No grant found.");
    process.exit(1);
  }
  const chain = chainForId(grant.chainId);
  const entryPoint = getEntryPoint("0.7");
  const rpcUrl = process.env.PROBE_RPC_URL;
  const publicClient = createPublicClient({ chain, transport: http(rpcUrl) });
  const account = await deserializePermissionAccountWithWallFlag(publicClient, entryPoint, grant.serialized);

  const callData = await account.encodeCalls([
    {
      to: CASH.USDT as Hex,
      value: 0n,
      data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [PANCAKESWAP.swapRouter as Hex, 1n] }),
    },
  ]);
  // account.getFactoryArgs() — NOT a manual slice of generateInitCode()'s
  // output. That earlier approach ("factory" = first 20 bytes of initCode)
  // was WRONG: generateInitCode() doesn't return a plain factory++factoryData
  // concatenation, and slicing it that way produced a garbage "factory"
  // address (confirmed directly: it decoded to bytes that are actually
  // calldata fragments, not a real contract). getFactoryArgs() is the
  // account's own correct accessor for this — same one viem's bundler client
  // uses internally under the hood.
  const { factory, factoryData } = await account.getFactoryArgs();
  const nonce: bigint = await account.getNonce();

  const unsignedUserOp: UserOperation<"0.7"> = {
    sender: account.address,
    nonce,
    factory,
    factoryData,
    callData,
    callGasLimit: 5_000_000n,
    verificationGasLimit: 20_000_000n,
    preVerificationGas: 200_000n,
    maxFeePerGas: 5_000_000_000n,
    maxPriorityFeePerGas: 1_500_000_000n,
    signature: "0x",
  };
  const userOpHash = getUserOperationHash({
    userOperation: unsignedUserOp,
    entryPointAddress: entryPoint.address as Hex,
    entryPointVersion: "0.7",
    chainId: chain.id,
  });
  const signature = await account.signUserOperation(unsignedUserOp);
  const packed = toPackedUserOperation({ ...unsignedUserOp, signature });

  console.log(`account: ${account.address}`);
  console.log(`userOpHash: ${userOpHash}`);

  const data = encodeFunctionData({
    abi: HANDLE_OPS_ABI,
    functionName: "handleOps",
    args: [[packed], "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"],
  });

  console.log("\n── eth_call EntryPoint.handleOps([op], beneficiary) ──");
  try {
    const result = await publicClient.call({ to: entryPoint.address as Hex, data });
    console.log(`Returned without reverting: ${result.data ?? "(empty, but no revert = success)"}`);
  } catch (err) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const e = err as any;
    const raw: Hex | undefined = e?.cause?.data ?? e?.data ?? e?.cause?.cause?.data;
    console.log(`REVERTED. raw revert data: ${raw ?? "(none)"}`);
    console.log(`shortMessage: ${e?.shortMessage ?? e?.message}`);
  }

  console.log("\n── debug_traceCall callTracer on the SAME handleOps call ──");
  const rawRpcUrl = rpcUrl ?? chain.rpcUrls.default.http[0];
  const res = await fetch(rawRpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "debug_traceCall",
      params: [
        { from: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266", to: entryPoint.address, data, gas: "0x5f5e100" },
        "latest",
        { tracer: "callTracer" },
      ],
    }),
  });
  const json = (await res.json()) as { result?: unknown; error?: { message: string } };
  if (json.error) console.log(`error: ${json.error.message}`);
  else console.log(JSON.stringify(json.result, null, 2));
}

main().catch((err) => {
  console.error("probe-handleops failed:", err);
  process.exit(1);
});
