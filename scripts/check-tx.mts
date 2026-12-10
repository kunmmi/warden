import { createPublicClient, http, formatUnits } from "viem";
import { chainForId, bscChain, CASH } from "../packages/core/src/index.js";

const pc = createPublicClient({ chain: chainForId(bscChain.id), transport: http() });
const hash = "0xc492046de72a745e95b355000c5bbf6c5d41c156e68c4ee82f1b81253789b806" as `0x${string}`;

const receipt = await pc.getTransactionReceipt({ hash });
console.log("status:", receipt.status);
console.log("block:", receipt.blockNumber);
console.log("gasUsed:", receipt.gasUsed.toString());
console.log("from:", receipt.from);
console.log("to:", receipt.to);
console.log("logs:", receipt.logs.length);

for (const log of receipt.logs) {
  console.log(`  ${log.address}: topics=${log.topics.length} data_len=${(log.data.length - 2) / 2}`);
}
