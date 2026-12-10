import { createPublicClient, http } from "viem";
import { chainForId, bscTestnet } from "../packages/core/src/index.js";

const addr = process.argv[2] as `0x${string}`;
const pc = createPublicClient({ chain: chainForId(bscTestnet.id), transport: http(process.env.PROBE_RPC_URL) });
const bal = await pc.getBalance({ address: addr });
console.log(`balance of ${addr}: ${bal} wei (${Number(bal) / 1e18} BNB)`);
