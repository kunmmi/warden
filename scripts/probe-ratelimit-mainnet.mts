import { createPublicClient, http } from "viem";
import { chainForId } from "../packages/core/src/index.js";

const addr = "0xf63d4139B25c836334edD76641356c6b74C86873" as const;
const pc = createPublicClient({ chain: chainForId(56), transport: http() });
const code = await pc.getCode({ address: addr });
console.log("RateLimitPolicy on BSC MAINNET:", code && code !== "0x" ? `DEPLOYED (${(code.length - 2) / 2}B)` : "MISSING");
if (code) {
  console.log("bytecode:", code);
}
