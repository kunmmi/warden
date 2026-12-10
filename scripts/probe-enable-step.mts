#!/usr/bin/env -S npx tsx
/**
 * Direct-to-chain diagnostic for the open "AA23 reverted 0x" bug (see the
 * 2026-08-07 entry in docs/PROGRESS.md). The bundler's own simulation gives
 * no revert reason beyond that bare string — this script bypasses Pimlico
 * entirely and calls Kernel's own `validateUserOp()` directly via `eth_call`
 * with `msg.sender` spoofed to the EntryPoint address (exactly what the
 * bundler does internally during simulation), so a revert here carries real
 * return data even when Pimlico's endpoint reports none.
 *
 * Deliberately reuses the REAL reconstruction path
 * (worker/src/executor.ts's deserializePermissionAccountWithWallFlag) rather
 * than writing a second copy of it — a second copy is exactly the class of
 * bug that caused the EnableNotApproved() issue in the first place (browser
 * and a divergent reconstruction disagreeing on what "the account" is).
 *
 * Run:
 *   npx tsx scripts/probe-enable-step.mts
 *
 * Reads the same files/env the worker does:
 *   ~/.warden/grant.json        (or WARDEN_GRANT_FILE override)
 *   ~/.warden/settings.json     bundlerApiKey / rpcTestnet
 *   or WARDEN_BUNDLER_API_KEY / WARDEN_BUNDLER_URL / WARDEN_RPC_TESTNET env vars
 *
 * This does NOT submit anything — read-only eth_call/debug_traceCall only.
 */

import {
  createPublicClient,
  http,
  encodeFunctionData,
  decodeErrorResult,
  erc20Abi,
  concat,
  pad,
  toHex,
  type Hex,
} from "viem";
import { getUserOperationHash, toPackedUserOperation, type UserOperation } from "viem/account-abstraction";
import { KernelV3AccountAbi } from "@zerodev/sdk";
import { getEntryPoint } from "@zerodev/sdk/constants";
import { chainForId, ENTRYPOINT, CASH, PANCAKESWAP } from "../packages/core/src/index.js";
import { resolveConfig } from "../worker/src/settings.js";
import { loadGrantFile } from "../worker/src/grant.js";
import { deserializePermissionAccountWithWallFlag } from "../worker/src/executor.js";

const line = (s = "") => console.log(s);
const section = (n: string) => {
  line();
  line(`── ${n} ${"─".repeat(Math.max(0, 60 - n.length))}`);
};

async function main() {
  const grant = loadGrantFile();
  if (!grant) {
    console.error(
      "No grant found at ~/.warden/grant.json (or WARDEN_GRANT_FILE). " +
        "Sign a grant in the dashboard first, or point WARDEN_GRANT_FILE at one.",
    );
    process.exit(1);
  }

  const cfg = resolveConfig();
  const chain = chainForId(grant.chainId);
  const rpcUrl = grant.chainId === chain.id && chain.id === 97 ? cfg.rpcTestnet : cfg.rpcMainnet;
  const entryPoint = getEntryPoint("0.7");

  section("SETUP");
  line(`chainId          : ${grant.chainId}`);
  line(`grant.smartAccount: ${grant.smartAccount}`);
  line(`grant.sessionKey  : ${grant.sessionKeyAddress}`);
  line(`rpcUrl (override) : ${rpcUrl ?? "(chain default)"}`);

  const publicClient = createPublicClient({ chain, transport: http(rpcUrl) });

  section("1. ACCOUNT / ENTRYPOINT");
  const account = await deserializePermissionAccountWithWallFlag(publicClient, entryPoint, grant.serialized);
  line(`reconstructed account.address : ${account.address}`);
  line(`grant.smartAccount            : ${grant.smartAccount}`);
  line(`MATCH: ${account.address.toLowerCase() === grant.smartAccount.toLowerCase() ? "YES" : "NO  <-- MISMATCH, stop here"}`);

  const [kernelCode, entryPointCode] = await Promise.all([
    publicClient.getCode({ address: account.address }),
    publicClient.getCode({ address: entryPoint.address as Hex }),
  ]);
  line(`entryPoint.address : ${entryPoint.address}`);
  line(`Kernel bytecode     : ${kernelCode && kernelCode !== "0x" ? `DEPLOYED (${(kernelCode.length - 2) / 2} bytes)` : "NOT DEPLOYED (counterfactual)"}`);
  line(`EntryPoint bytecode : ${entryPointCode && entryPointCode !== "0x" ? `DEPLOYED (${(entryPointCode.length - 2) / 2} bytes)` : "MISSING <-- would explain everything"}`);

  section("2. NONCE DECODING");
  const nonce: bigint = await account.getNonce();
  const seq = nonce & ((1n << 64n) - 1n);
  const key = nonce >> 64n; // 192 bits: 1 byte mode + 1 byte type + 20 byte identifier + 2 byte custom key
  const keyHex = pad(toHex(key), { size: 24 }); // 24 bytes = 192 bits
  const mode = keyHex.slice(2, 4);
  const vType = keyHex.slice(4, 6);
  const identifier = `0x${keyHex.slice(6, 46)}`;
  const customKey = keyHex.slice(46, 50);
  line(`nonce (raw)       : ${nonce}`);
  line(`sequence          : ${seq}`);
  line(`validatorMode     : 0x${mode}  (expected 0x01 = ENABLE for first permission UserOp)`);
  line(`validatorType     : 0x${vType}  (expected 0x02 = PERMISSION)`);
  line(`validator identifier (20B): ${identifier}`);
  line(`custom nonce key  : 0x${customKey}`);

  section("6. PERMISSION IDENTIFIER");
  // account.kernelPluginManager exposes the same getIdentifier() the nonce/enable
  // path uses internally — compare it against what the nonce actually encodes.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const kpm = (account as any).kernelPluginManager;
  const managerIdentifier: Hex | undefined = kpm?.getIdentifier?.();
  line(`kernelPluginManager.getIdentifier(): ${managerIdentifier ?? "(not exposed on this account object)"}`);
  line(`nonce-encoded identifier (mode+type+addr): 0x${mode}${vType}${identifier.slice(2)}`);
  if (managerIdentifier) {
    const same = managerIdentifier.toLowerCase() === `0x${mode}${vType}${identifier.slice(2)}`.toLowerCase();
    line(`MATCH: ${same ? "YES" : "NO  <-- the UserOp is being built for a DIFFERENT validator than the one installed"}`);
  }

  section("7/8. BUILD A REAL UserOp (policy-legal no-op: approve 1 wei of USDT to PancakeSwap router)");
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

  const initCode = kernelCode && kernelCode !== "0x" ? "0x" : await account.generateInitCode();

  // Generous manual gas, matching the "up to 5,000,000" already ruled out in
  // the diagnostic trail — this is a read-only eth_call, not a submission, so
  // there's no cost to being generous.
  const verificationGasLimit = 5_000_000n;
  const callGasLimit = 3_000_000n;
  const preVerificationGas = 200_000n;
  const maxPriorityFeePerGas = 1_500_000_000n; // 1.5 gwei
  const maxFeePerGas = 5_000_000_000n; // 5 gwei

  const unsignedUserOp: UserOperation<"0.7"> = {
    sender: account.address,
    nonce,
    factory: initCode !== "0x" ? (`0x${initCode.slice(2, 42)}` as Hex) : undefined,
    factoryData: initCode !== "0x" ? (`0x${initCode.slice(42)}` as Hex) : undefined,
    callData,
    callGasLimit,
    verificationGasLimit,
    preVerificationGas,
    maxFeePerGas,
    maxPriorityFeePerGas,
    paymaster: undefined,
    paymasterVerificationGasLimit: undefined,
    paymasterPostOpGasLimit: undefined,
    paymasterData: undefined,
    signature: "0x",
  };

  const userOpHash = getUserOperationHash({
    userOperation: unsignedUserOp,
    entryPointAddress: entryPoint.address as Hex,
    entryPointVersion: "0.7",
    chainId: chain.id,
  });
  line(`userOpHash (canonical, via viem's getUserOperationHash): ${userOpHash}`);

  // Real signing through the account's own signUserOperation — this is the
  // SAME code path client.sendUserOperation uses, so if enable-mode wrapping
  // has a bug, it shows up here too rather than in a hand-rolled signature.
  const signature = await account.signUserOperation(unsignedUserOp);
  line(`signature (${(signature.length - 2) / 2} bytes): ${signature.slice(0, 80)}…`);

  const signedUserOp: UserOperation<"0.7"> = { ...unsignedUserOp, signature };
  const packed = toPackedUserOperation(signedUserOp);

  section("9. DIRECT Kernel.validateUserOp eth_call (bypassing the bundler)");
  const data = encodeFunctionData({
    abi: KernelV3AccountAbi,
    functionName: "validateUserOp",
    args: [packed, userOpHash, 0n],
  });

  try {
    const result = await publicClient.call({
      account: entryPoint.address as Hex, // spoof msg.sender = EntryPoint, same as bundler simulation
      to: account.address,
      data,
    });
    line(`SUCCESS — validateUserOp returned: ${result.data}`);
    line(`(0 = valid, 1 = signature failure, other = time-range packed validationData)`);
  } catch (err) {
    line(`REVERTED. Decoding…`);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const e = err as any;
    const raw: Hex | undefined = e?.cause?.data ?? e?.data ?? e?.cause?.cause?.data;
    line(`raw revert data: ${raw ?? "(none surfaced by viem either — genuinely empty)"}`);
    if (raw && raw !== "0x") {
      line(`selector: ${raw.slice(0, 10)}`);
      try {
        const decoded = decodeErrorResult({ abi: KernelV3AccountAbi, data: raw });
        line(`decoded custom error: ${decoded.errorName}(${decoded.args?.join(", ") ?? ""})`);
      } catch {
        line(`(selector not present in KernelV3AccountAbi's own errors — may belong to a policy/signer module instead)`);
      }
    } else {
      line(`Confirms the bundler wasn't lying: Kernel's own eth_call revert is ALSO empty.`);
      line(`This points at an out-of-gas-during-simulation or an assembly-level`);
      line(`revert (e.g. a low-level call inside _installPermission that doesn't`);
      line(`bubble up reason data) rather than a Solidity require()/custom error.`);
      line(`Next step: debug_traceCall below, to find which nested call actually failed.`);
    }
  }

  section("10. debug_traceCall (best-effort — many public RPCs disable this)");
  try {
    const trace = await publicClient.transport.request({
      method: "debug_traceCall" as never,
      params: [
        { from: entryPoint.address, to: account.address, data },
        "latest",
        { tracer: "callTracer" },
      ] as never,
    });
    line(JSON.stringify(trace, null, 2));
  } catch (err) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const e = err as any;
    line(`debug_traceCall unavailable on this RPC: ${e?.shortMessage ?? e?.message ?? String(e)}`);
    line(`If you have a Pimlico/QuickNode/Alchemy RPC with debug namespace enabled,`);
    line(`set WARDEN_RPC_TESTNET to it and re-run — that's the highest-value next signal.`);
  }

  section("5. MODULE BYTECODE CHECK (permission signer + policy addresses)");
  // Pulled from the account's own reconstructed plugin — not hardcoded — so
  // this checks the addresses THIS run actually resolved to, not addresses
  // copied from docs that may be stale.
  const regular = kpm?.regularValidator ?? kpm?.regular;
  const signerAddr: string | undefined = regular?.signer?.signerContractAddress;
  if (signerAddr) {
    const code = await publicClient.getCode({ address: signerAddr as Hex });
    line(`permission ECDSA signer module (${signerAddr}): ${code && code !== "0x" ? `DEPLOYED (${(code.length - 2) / 2}B)` : "MISSING <-- likely root cause if empty"}`);
  } else {
    line(`(signer module address not reachable via kernelPluginManager on this SDK version — see section 6's raw dump)`);
  }
  const policies: Array<{ policyParams?: { type?: string } }> | undefined = regular?.policies;
  if (Array.isArray(policies)) {
    line(`policy count: ${policies.length}`);
  }

  line();
  line("Done. Paste this whole output back for the next-highest-information step.");
}

main().catch((err) => {
  console.error("probe-enable-step failed unexpectedly:", err);
  process.exit(1);
});
