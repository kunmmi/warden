import { createPublicClient, http } from "viem";
import { chainForId } from "../packages/core/src/index.js";

const pc = createPublicClient({ chain: chainForId(97), transport: http() });
const code = await pc.getCode({ address: "0x4e59b44847b379578588920cA78FbF26c0B4956" });
console.log("deterministic CREATE2 deployer on BSC testnet:", code && code !== "0x" ? `DEPLOYED (${(code.length - 2) / 2}B)` : "MISSING");
