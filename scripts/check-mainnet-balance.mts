import { createPublicClient, http, erc20Abi } from "viem";
import { chainForId, bscChain, CASH } from "../packages/core/src/index.js";

const account = "0x9D198D97f78f476B80880a4bEDC37B423EaEf9C5" as const;
const pc = createPublicClient({ chain: chainForId(bscChain.id), transport: http() });

const [bnb, usdt] = await Promise.all([
  pc.getBalance({ address: account }),
  pc
    .readContract({ address: CASH.USDT as `0x${string}`, abi: erc20Abi, functionName: "balanceOf", args: [account] })
    .catch(() => 0n),
]);

console.log("BNB:", Number(bnb) / 1e18);
console.log("USDT:", Number(usdt) / 1e18);
