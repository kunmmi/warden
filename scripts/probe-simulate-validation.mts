#!/usr/bin/env -S npx tsx
/**
 * CORRECTION to scripts/probe-enable-step.mts's section 9.
 *
 * That script called `eth_call({ to: account.address, data: validateUserOp(...) })`
 * directly. It reported "SUCCESS" — but the account is COUNTERFACTUAL (never
 * deployed, confirmed in section 1: "Kernel bytecode: NOT DEPLOYED"). A call to
 * an address with NO CODE always succeeds trivially in EVM semantics (empty
 * return, no revert) — so that "success" was a false positive, not proof
 * Kernel's validation logic works. It never actually exercised the account's
 * real validateUserOp code at all.
 *
 * This script fixes that by calling EntryPoint's own `simulateValidation()`,
 * which — like the real bundler's simulation — runs initCode (deploying the
 * account via the factory) AND validateUserOp in one atomic call, exactly
 * mirroring what Pimlico does internally. It is designed to ALWAYS revert
 * (with a ValidationResult/FailedOp custom error carrying the real outcome,
 * or — if something reverts INSIDE validateUserOp itself — the underlying
 * revert bubbles through). Combined with debug_traceCall, this should finally
 * show the actual failing nested call.
 *
 * Run:
 *   npx tsx scripts/probe-simulate-validation.mts
 */

import { createPublicClient, http, encodeFunctionData, decodeErrorResult, erc20Abi, type Hex } from "viem";
import { getUserOperationHash, toPackedUserOperation, type UserOperation } from "viem/account-abstraction";
import { getEntryPoint } from "@zerodev/sdk/constants";
import { chainForId, ENTRYPOINT, CASH, PANCAKESWAP } from "../packages/core/src/index.js";
import { loadGrantFile } from "../worker/src/grant.js";
import { deserializePermissionAccountWithWallFlag } from "../worker/src/executor.js";

// Minimal EntryPoint v0.7 ABI fragment — just what this script needs.
const ENTRYPOINT_V07_ABI = [
  {
    type: "function",
    name: "simulateValidation",
    stateMutability: "nonpayable",
    inputs: [
      {
        name: "userOp",
        type: "tuple",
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
    ],
    outputs: [],
  },
  {
    type: "error",
    name: "FailedOp",
    inputs: [
      { name: "opIndex", type: "uint256" },
      { name: "reason", type: "string" },
    ],
  },
  {
    type: "error",
    name: "FailedOpWithRevert",
    inputs: [
      { name: "opIndex", type: "uint256" },
      { name: "reason", type: "string" },
      { name: "inner", type: "bytes" },
    ],
  },
] as const;

async function main() {
  const grant = loadGrantFile();
  if (!grant) {
    console.error("No grant found at ~/.warden/grant.json.");
    process.exit(1);
  }
  const chain = chainForId(grant.chainId);
  const entryPoint = getEntryPoint("0.7");
  const rpcUrl = process.env.PROBE_RPC_URL;
  const publicClient = createPublicClient({ chain, transport: http(rpcUrl) });
  if (rpcUrl) console.log(`(using override RPC: ${rpcUrl})`);
  const account = await deserializePermissionAccountWithWallFlag(publicClient, entryPoint, grant.serialized);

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
  const initCode = await account.generateInitCode();
  const nonce: bigint = await account.getNonce();

  const unsignedUserOp: UserOperation<"0.7"> = {
    sender: account.address,
    nonce,
    factory: initCode !== "0x" ? (`0x${initCode.slice(2, 42)}` as Hex) : undefined,
    factoryData: initCode !== "0x" ? (`0x${initCode.slice(42)}` as Hex) : undefined,
    callData,
    callGasLimit: 3_000_000n,
    verificationGasLimit: 5_000_000n,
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

  console.log(`account: ${account.address} (counterfactual — this call deploys it AS PART OF the simulation)`);
  console.log(`userOpHash: ${userOpHash}`);

  const data = encodeFunctionData({ abi: ENTRYPOINT_V07_ABI, functionName: "simulateValidation", args: [packed] });

  console.log("\n── eth_call EntryPoint.simulateValidation (deploy + validateUserOp, atomic) ──");
  try {
    const result = await publicClient.call({ to: entryPoint.address as Hex, data });
    console.log(`Unexpectedly returned without reverting: ${result.data}`);
    console.log(`(simulateValidation ALWAYS reverts by design — an actual return means something's off in ABI/decoding, not a real "pass")`);
  } catch (err) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const e = err as any;
    const raw: Hex | undefined = e?.cause?.data ?? e?.data ?? e?.cause?.cause?.data;
    console.log(`raw revert data: ${raw ?? "(none)"}`);
    if (raw && raw !== "0x") {
      try {
        const decoded = decodeErrorResult({ abi: ENTRYPOINT_V07_ABI, data: raw });
        console.log(`decoded: ${decoded.errorName}(${decoded.args?.map(String).join(", ")})`);
      } catch {
        console.log(`selector ${raw.slice(0, 10)} isn't ValidationResult/FailedOp — likely an unwrapped inner revert. Raw: ${raw}`);
      }
    }
  }

  console.log("\n── debug_traceCall, opcode-level, LAST 40 instructions before revert ──");
  try {
    const rawRpcUrl2 = rpcUrl ?? chain.rpcUrls.default.http[0];
    const res2 = await fetch(rawRpcUrl2, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "debug_traceCall",
        params: [
          { from: "0x0000000000000000000000000000000000000000", to: entryPoint.address, data, gas: "0x5f5e100" },
          "latest",
          { disableStorage: true, disableMemory: true },
        ],
      }),
    });
    const json2 = (await res2.json()) as {
      result?: { structLogs?: Array<{ pc: number; op: string; depth: number; gasCost: number; error?: string }>; failed?: boolean; gas?: number };
      error?: { message: string };
    };
    if (json2.error) {
      console.log(`error: ${json2.error.message}`);
    } else {
      const logs = json2.result?.structLogs ?? [];
      console.log(`total opcodes executed: ${logs.length}, failed: ${json2.result?.failed}`);
      const last = logs.slice(-40);
      for (const l of last) {
        console.log(`  pc=${l.pc} depth=${l.depth} ${l.op}${l.error ? ` ERROR: ${l.error}` : ""}`);
      }
    }
  } catch (err) {
    console.log(`opcode trace failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  console.log("\n── debug_traceCall, callTracer (full nested tree — deploy + validate) ──");
  try {
    // Raw fetch instead of viem's transport — viem's request() choked on this
    // large a calldata payload for a non-standard method ("invalid string
    // length", code -32602, client-side). A plain HTTP POST sidesteps it.
    const rawRpcUrl = rpcUrl ?? chain.rpcUrls.default.http[0];
    const res = await fetch(rawRpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "debug_traceCall",
        params: [
          { from: "0x0000000000000000000000000000000000000000", to: entryPoint.address, data, gas: "0x5f5e100" },
          "latest",
          { tracer: "callTracer" },
        ],
      }),
    });
    const json = (await res.json()) as { result?: unknown; error?: { message: string; code: number } };
    if (json.error) {
      console.log(`debug_traceCall RPC error: ${json.error.message} (code ${json.error.code})`);
    } else {
      console.log(JSON.stringify(json.result, null, 2));
    }
  } catch (err) {
    console.log(`debug_traceCall unavailable: ${err instanceof Error ? err.message : String(err)}`);
  }
}

main().catch((err) => {
  console.error("probe-simulate-validation failed:", err);
  process.exit(1);
});
