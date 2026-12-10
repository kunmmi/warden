#!/usr/bin/env -S npx tsx
/**
 * Isolating test: does a FRESH account with ONLY a sudo (ECDSA owner)
 * validator — no regular/session-key validator at all — deploy successfully
 * via the same factory, on the same forked BSC testnet, through the same
 * EntryPoint.handleOps path that keeps failing with AA13?
 *
 * If this succeeds: the factory/SenderCreator/EntryPoint path itself is fine
 * for fresh accounts — the AA13 is specific to combining sudo+regular
 * validators in the initCode at deploy time.
 *
 * If this ALSO fails with AA13: the problem is more fundamental — something
 * about this factory/chain/EntryPoint combination for ANY fresh deployment,
 * unrelated to permission validators or policies at all.
 *
 * Run:
 *   PROBE_RPC_URL=http://127.0.0.1:8547 npx tsx scripts/probe-sudo-only-deploy.mts
 */
import { createPublicClient, http, encodeFunctionData, decodeErrorResult, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createKernelAccount } from "@zerodev/sdk";
import { KERNEL_V3_3, getEntryPoint } from "@zerodev/sdk/constants";
import { signerToEcdsaValidator } from "@zerodev/ecdsa-validator";
import { getUserOperationHash, toPackedUserOperation, type UserOperation } from "viem/account-abstraction";
import { chainForId, bscTestnet } from "../packages/core/src/index.js";

const ENTRYPOINT_ERRORS = [
  { type: "error", name: "FailedOp", inputs: [{ name: "opIndex", type: "uint256" }, { name: "reason", type: "string" }] },
  { type: "error", name: "FailedOpWithRevert", inputs: [{ name: "opIndex", type: "uint256" }, { name: "reason", type: "string" }, { name: "inner", type: "bytes" }] },
] as const;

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
  const chain = chainForId(bscTestnet.id);
  const entryPoint = getEntryPoint("0.7");
  const rpcUrl = process.env.PROBE_RPC_URL;
  const publicClient = createPublicClient({ chain, transport: http(rpcUrl) });
  const kernelVersion = KERNEL_V3_3;

  const ownerPrivateKey = generatePrivateKey();
  const ownerAccount = privateKeyToAccount(ownerPrivateKey);
  const ecdsaValidator = await signerToEcdsaValidator(publicClient, { signer: ownerAccount, entryPoint, kernelVersion });

  const account = await createKernelAccount(publicClient, { entryPoint, kernelVersion, plugins: { sudo: ecdsaValidator } });
  console.log(`fresh sudo-only account: ${account.address}`);

  // Fund it on the local fork (anvil-only RPC method) so a real balance can't
  // be the confounder — isolates the deploy path from prefund availability.
  await fetch(rpcUrl!, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "anvil_setBalance", params: [account.address, "0xDE0B6B3A7640000"] }),
  });
  const bal = await publicClient.getBalance({ address: account.address });
  console.log(`funded balance: ${bal} wei (${Number(bal) / 1e18} BNB)`);

  const initCode = await account.generateInitCode();
  const nonce: bigint = await account.getNonce();

  // Trivial no-op call: send 0 value to self, empty data.
  const callData = await account.encodeCalls([{ to: account.address, value: 0n, data: "0x" }]);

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

  const data = encodeFunctionData({
    abi: HANDLE_OPS_ABI,
    functionName: "handleOps",
    args: [[packed], "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"],
  });

  console.log("\n── debug_traceCall EntryPoint.handleOps([sudo-only deploy op], beneficiary) ──");
  const res = await fetch(rpcUrl!, {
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
  const json = (await res.json()) as {
    result?: { output?: Hex; gasUsed?: string; error?: string; calls?: Array<{ to?: string; input?: string; gasUsed?: string; error?: string; calls?: unknown[] }> };
    error?: { message: string };
  };
  if (json.error) {
    console.log("RPC error:", json.error.message);
    return;
  }
  console.log(`gasUsed: ${json.result?.gasUsed}`);
  console.log(`top-level error: ${json.result?.error ?? "(none — call tree completed)"}`);
  console.log(`nested call count: ${json.result?.calls?.length ?? 0}`);
  function walk(n: { to?: string; input?: string; gasUsed?: string; error?: string; calls?: unknown[] } | undefined, depth: number) {
    if (!n) return;
    console.log(`${"  ".repeat(depth)}to=${n.to} gasUsed=${n.gasUsed} error=${n.error ?? "-"} input=${n.input?.slice(0, 42)}…`);
    for (const c of n.calls ?? []) walk(c as typeof n, depth + 1);
  }
  for (const c of json.result?.calls ?? []) walk(c, 1);

  const output = json.result?.output;
  if (output && output !== "0x") {
    try {
      const decoded = decodeErrorResult({ abi: ENTRYPOINT_ERRORS, data: output });
      console.log(`DECODED: ${decoded.errorName}(${decoded.args?.join(", ")})`);
    } catch {
      console.log(`output present but not FailedOp/FailedOpWithRevert: ${output.slice(0, 20)}…`);
    }
  } else {
    console.log("No output / empty — likely SUCCEEDED (handleOps has no return value on success).");
  }

  const code = await publicClient.getCode({ address: account.address });
  console.log(`\naccount bytecode after (should still be pre-deploy on this read-only fork): ${code && code !== "0x" ? "DEPLOYED" : "not deployed (expected — debug_traceCall doesn't persist state)"}`);
}

main().catch((e) => {
  console.error("probe-sudo-only-deploy failed:", e);
  process.exit(1);
});
