import { createPublicClient, http } from "viem";
import { chainForId } from "../packages/core/src/index.js";

const account = "0xD16150c44DCbF4E071fBC3dfFc8A684618e8116A" as const;
const chain = chainForId(97);
const pc = createPublicClient({ chain, transport: http() });

const bal = await pc.getBalance({ address: account });
console.log("native balance (wei):", bal.toString());
console.log("native balance (BNB):", Number(bal) / 1e18);
