import { createPublicClient, http, type Hex } from "viem";
import { mainnet } from "viem/chains";

const pc = createPublicClient({ chain: mainnet, transport: http() });
const tx = await pc.getTransaction({ hash: "0xf30fd564c058ef69f10378a9ea3f3c7d1947414ccb1a081d1532e898e55fe32a" as Hex });
const input = tx.input;
const marker = "60808060405234610016576106cb908161001c8239f35b600080fdfe";
const idx = input.toLowerCase().indexOf(marker);

const body = input.slice(2);
const idxInBody = idx - 2;
for (let i = Math.max(0, idxInBody - 320); i < idxInBody + 64; i += 64) {
  const word = body.slice(i, i + 64);
  const byteOffset = i / 2;
  const tag = i === idxInBody ? "  <-- bytecode starts here" : "";
  console.log(`byte ${String(byteOffset).padStart(5)}: ${word}${tag}`);
}
