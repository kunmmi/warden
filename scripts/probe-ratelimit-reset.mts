import { createPublicClient, http } from "viem";
import { chainForId } from "../packages/core/src/index.js";

const addr = "0x6a06358e6B283921dEcEabE7e8A3741D506cca9B" as const;
for (const chainId of [97, 56]) {
  const pc = createPublicClient({ chain: chainForId(chainId), transport: http() });
  const code = await pc.getCode({ address: addr });
  console.log(`RATE_LIMIT_POLICY_WITH_RESET on chain ${chainId}:`, code && code !== "0x" ? `DEPLOYED (${(code.length - 2) / 2}B)` : "MISSING");
}
