import { createPublicClient, http, decodeEventLog, erc20Abi, formatUnits } from "viem";
import { chainForId, bscChain, CASH } from "../packages/core/src/index.js";

const pc = createPublicClient({ chain: chainForId(bscChain.id), transport: http() });
const hash = "0xc492046de72a745e95b355000c5bbf6c5d41c156e68c4ee82f1b81253789b806" as `0x${string}`;
const account = "0x9D198D97f78f476B80880a4bEDC37B423EaEf9C5";

const receipt = await pc.getTransactionReceipt({ hash });

for (const log of receipt.logs) {
  if (log.address.toLowerCase() === CASH.USDT.toLowerCase() || log.address.toLowerCase() === CASH.WBNB.toLowerCase()) {
    try {
      const decoded = decodeEventLog({ abi: erc20Abi, data: log.data, topics: log.topics });
      if (decoded.eventName === "Transfer") {
        const token = log.address.toLowerCase() === CASH.USDT.toLowerCase() ? "USDT" : "WBNB";
        const decimals = 18;
        console.log(
          `${token} Transfer: ${decoded.args.from} -> ${decoded.args.to} : ${formatUnits(decoded.args.value, decimals)}`,
        );
      }
    } catch {
      // not a Transfer event, skip
    }
  }
}

console.log("\n--- current balances ---");
const [bnb, usdt, wbnb] = await Promise.all([
  pc.getBalance({ address: account as `0x${string}` }),
  pc.readContract({ address: CASH.USDT as `0x${string}`, abi: erc20Abi, functionName: "balanceOf", args: [account as `0x${string}`] }),
  pc.readContract({ address: CASH.WBNB as `0x${string}`, abi: erc20Abi, functionName: "balanceOf", args: [account as `0x${string}`] }),
]);
console.log("native BNB:", formatUnits(bnb, 18));
console.log("USDT:", formatUnits(usdt, 18));
console.log("WBNB:", formatUnits(wbnb, 18));
