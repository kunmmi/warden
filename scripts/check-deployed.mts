import { createPublicClient, http } from "viem";
import { chainForId, bscTestnet } from "../packages/core/src/index.js";

const pc = createPublicClient({ chain: chainForId(bscTestnet.id), transport: http() });
const code = await pc.getCode({ address: "0xD16150c44DCbF4E071fBC3dfFc8A684618e8116A" });
console.log("account bytecode:", code && code !== "0x" ? `DEPLOYED (${(code.length - 2) / 2}B)` : "still not deployed");
