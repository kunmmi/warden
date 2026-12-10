import { decodeErrorResult } from "viem";

const ENTRYPOINT_ERRORS = [
  { type: "error", name: "FailedOp", inputs: [{ name: "opIndex", type: "uint256" }, { name: "reason", type: "string" }] },
  { type: "error", name: "FailedOpWithRevert", inputs: [{ name: "opIndex", type: "uint256" }, { name: "reason", type: "string" }, { name: "inner", type: "bytes" }] },
] as const;

async function main() {
  const rpcUrl = process.env.PROBE_RPC_URL!;
  const grant = JSON.parse(await (await import("node:fs/promises")).readFile(process.env.WARDEN_GRANT_FILE!, "utf8"));
  const { createPublicClient, http, encodeFunctionData } = await import("viem");
  const { getEntryPoint } = await import("@zerodev/sdk/constants");
  const { chainForId, CASH, PANCAKESWAP } = await import("../packages/core/src/index.js");
  const { deserializePermissionAccountWithWallFlag } = await import("../worker/src/executor.js");
  const { getUserOperationHash, toPackedUserOperation } = await import("viem/account-abstraction");
  const { erc20Abi } = await import("viem");

  const chain = chainForId(grant.chainId);
  const entryPoint = getEntryPoint("0.7");
  const publicClient = createPublicClient({ chain, transport: http(rpcUrl) });
  const account = await deserializePermissionAccountWithWallFlag(publicClient, entryPoint, grant.serialized);

  const callData = await account.encodeCalls([
    { to: CASH.USDT as `0x${string}`, value: 0n, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [PANCAKESWAP.swapRouter as `0x${string}`, 1n] }) },
  ]);
  const initCode = await account.generateInitCode();
  const nonce: bigint = await account.getNonce();
  const unsignedUserOp = {
    sender: account.address,
    nonce,
    factory: initCode !== "0x" ? (`0x${initCode.slice(2, 42)}` as `0x${string}`) : undefined,
    factoryData: initCode !== "0x" ? (`0x${initCode.slice(42)}` as `0x${string}`) : undefined,
    callData,
    callGasLimit: 5_000_000n,
    verificationGasLimit: 20_000_000n,
    preVerificationGas: 200_000n,
    maxFeePerGas: 5_000_000_000n,
    maxPriorityFeePerGas: 1_500_000_000n,
    signature: "0x" as `0x${string}`,
  };
  const userOpHash = getUserOperationHash({ userOperation: unsignedUserOp, entryPointAddress: entryPoint.address as `0x${string}`, entryPointVersion: "0.7", chainId: chain.id });
  const signature = await account.signUserOperation(unsignedUserOp);
  const packed = toPackedUserOperation({ ...unsignedUserOp, signature });

  const HANDLE_OPS_ABI = [{ type: "function", name: "handleOps", stateMutability: "nonpayable", inputs: [{ name: "ops", type: "tuple[]", components: [{ name: "sender", type: "address" }, { name: "nonce", type: "uint256" }, { name: "initCode", type: "bytes" }, { name: "callData", type: "bytes" }, { name: "accountGasLimits", type: "bytes32" }, { name: "preVerificationGas", type: "uint256" }, { name: "gasFees", type: "bytes32" }, { name: "paymasterAndData", type: "bytes" }, { name: "signature", type: "bytes" }] }, { name: "beneficiary", type: "address" }], outputs: [] }] as const;
  const data = encodeFunctionData({ abi: HANDLE_OPS_ABI, functionName: "handleOps", args: [[packed], "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"] });

  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "debug_traceCall", params: [{ from: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266", to: entryPoint.address, data, gas: "0x5f5e100" }, "latest", { tracer: "callTracer" }] }),
  });
  const json = (await res.json()) as { result?: { output?: `0x${string}`; gasUsed?: string; calls?: unknown[] } };
  const output = json.result?.output;
  console.log("gasUsed:", json.result?.gasUsed);
  console.log("nested call count:", json.result?.calls?.length ?? 0);
  console.log("raw output:", output?.slice(0, 20), "...");
  if (output) {
    try {
      const decoded = decodeErrorResult({ abi: ENTRYPOINT_ERRORS, data: output });
      console.log("DECODED:", decoded.errorName, decoded.args);
    } catch (e) {
      console.log("decode failed:", e instanceof Error ? e.message : e);
    }
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
