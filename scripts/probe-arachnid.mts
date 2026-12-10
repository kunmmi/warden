import { createPublicClient, http } from "viem";
import { mainnet } from "viem/chains";
import { chainForId } from "../packages/core/src/index.js";

const ARACHNID = "0x4e59b44847b379578588920cA78FbF26c0B4956C" as const;

const targets = [
  { name: "BSC testnet", chain: chainForId(97) },
  { name: "BSC mainnet", chain: chainForId(56) },
  { name: "Ethereum mainnet", chain: mainnet },
] as const;

for (const { name, chain } of targets) {
  const pc = createPublicClient({ chain, transport: http() });
  const code = await pc.getCode({ address: ARACHNID });
  console.log(`${name}: Arachnid deployer ${code && code !== "0x" ? `DEPLOYED (${(code.length - 2) / 2}B)` : "MISSING"}`);
}
