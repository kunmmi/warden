#!/usr/bin/env -S npx tsx
/**
 * Isolates the factory call itself: replays factory.call(factoryData)
 * directly via eth_call, bypassing EntryPoint/SenderCreator entirely, to see
 * whether the factory reverts on its own (with a real, undistorted revert
 * reason) or succeeds — narrowing down the "AA13 initCode failed or OOG"
 * finding from probe-handleops.mts.
 */
import { createPublicClient, http, decodeErrorResult, type Hex } from "viem";
import { getEntryPoint } from "@zerodev/sdk/constants";
import { chainForId } from "../packages/core/src/index.js";
import { loadGrantFile } from "../worker/src/grant.js";
import { deserializePermissionAccountWithWallFlag } from "../worker/src/executor.js";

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

  const initCode = await account.generateInitCode();
  const factory = `0x${initCode.slice(2, 42)}` as Hex;
  const factoryData = `0x${initCode.slice(42)}` as Hex;

  console.log(`factory: ${factory}`);
  console.log(`factoryData (${(factoryData.length - 2) / 2} bytes): ${factoryData.slice(0, 74)}…`);

  const [factoryCode] = await Promise.all([publicClient.getCode({ address: factory })]);
  console.log(`factory bytecode: ${factoryCode && factoryCode !== "0x" ? `DEPLOYED (${(factoryCode.length - 2) / 2}B)` : "MISSING"}`);

  console.log("\n── eth_call factory.call(factoryData) directly ──");
  try {
    const result = await publicClient.call({ to: factory, data: factoryData });
    console.log(`SUCCESS. Returned: ${result.data}`);
    console.log(`(decode as address — expected sender ${account.address}): 0x${result.data?.slice(-40)}`);
  } catch (err) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const e = err as any;
    const raw: Hex | undefined = e?.cause?.data ?? e?.data ?? e?.cause?.cause?.data;
    console.log(`REVERTED. shortMessage: ${e?.shortMessage ?? e?.message}`);
    console.log(`raw revert data: ${raw ?? "(none)"}`);
  }
}

main().catch((err) => {
  console.error("probe-factory-direct failed:", err);
  process.exit(1);
});
