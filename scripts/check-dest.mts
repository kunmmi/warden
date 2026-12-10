import { createPublicClient, http, erc20Abi, formatUnits } from "viem";
import { chainForId, bscChain, CASH } from "../packages/core/src/index.js";

const dest = "0x4741779c7e0c4791c0b14c808ed49abe62021236" as const;
const pc = createPublicClient({ chain: chainForId(bscChain.id), transport: http() });
const [bnb, usdt, wbnb] = await Promise.all([
  pc.getBalance({ address: dest }),
  pc.readContract({ address: CASH.USDT as `0x${string}`, abi: erc20Abi, functionName: "balanceOf", args: [dest] }),
  pc.readContract({ address: CASH.WBNB as `0x${string}`, abi: erc20Abi, functionName: "balanceOf", args: [dest] }),
]);
console.log("dest BNB:", formatUnits(bnb, 18));
console.log("dest USDT:", formatUnits(usdt, 18));
console.log("dest WBNB:", formatUnits(wbnb, 18));
