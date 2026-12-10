import { createPublicClient, http, keccak256, concatHex, type Hex } from "viem";
import { mainnet } from "viem/chains";

const ARACHNID = "0x4e59b44847b379578588920cA78FbF26c0B4956C" as const;
const TARGET = "0xf63d4139B25c836334edD76641356c6b74C86873".toLowerCase();
const TX_HASH = "0xf30fd564c058ef69f10378a9ea3f3c7d1947414ccb1a081d1532e898e55fe32a" as Hex;

function create2Address(deployer: Hex, salt: Hex, initCodeHash: Hex): string {
  const packed = concatHex(["0xff", deployer, salt, initCodeHash]);
  const hash = keccak256(packed);
  return `0x${hash.slice(-40)}`.toLowerCase();
}

async function main() {
  const pc = createPublicClient({ chain: mainnet, transport: http() });
  const tx = await pc.getTransaction({ hash: TX_HASH });
  const input = tx.input;
  console.log(`raw input length: ${(input.length - 2) / 2} bytes`);

  // Locate the creation-bytecode by its unmistakable Solidity minimal-runtime
  // constructor prefix (matches the on-chain runtime bytecode we already
  // confirmed via eth_getCode on BSC mainnet).
  const marker = "60808060405234610016576106cb908161001c8239f35b600080fdfe";
  const idx = input.toLowerCase().indexOf(marker);
  if (idx < 0) {
    console.log("marker not found — dumping full input for manual inspection:");
    console.log(input);
    return;
  }
  console.log(`bytecode marker found at hex offset ${idx} (byte ${idx / 2})`);

  // Confirmed by manually dumping word-aligned offsets (scripts/dump-region.mts):
  // the length word (0x707 = 1799) sits 2 words before the bytecode start, not
  // immediately adjacent — there's one extra all-zero word between them.
  const lenWordStart = idx - 128;
  const lenHex = input.slice(lenWordStart, lenWordStart + 64);
  const declaredLen = parseInt(lenHex, 16);
  console.log(`declared length word: 0x${lenHex} = ${declaredLen} bytes`);

  const codeHex = `0x${input.slice(idx, idx + declaredLen * 2)}` as Hex;
  console.log(`extracted creationCode: ${(codeHex.length - 2) / 2} bytes, starts ${codeHex.slice(0, 40)}…, ends …${codeHex.slice(-40)}`);

  const initCodeHash = keccak256(codeHex);
  console.log(`keccak256(creationCode) = ${initCodeHash}`);

  // Try the zero salt and a handful of common conventions first (cheap).
  const candidates: { label: string; salt: Hex }[] = [
    { label: "zero salt", salt: `0x${"00".repeat(32)}` as Hex },
    { label: 'keccak256("RateLimitPolicy")', salt: keccak256(Buffer.from("RateLimitPolicy")) },
    { label: 'keccak256("RATE_LIMIT_POLICY")', salt: keccak256(Buffer.from("RATE_LIMIT_POLICY")) },
  ];
  for (const c of candidates) {
    const addr = create2Address(ARACHNID, c.salt, initCodeHash);
    console.log(`  ${c.label}: predicted=${addr} ${addr === TARGET ? "*** MATCH ***" : ""}`);
  }

  // Exhaustive fallback: scan every 32-byte-aligned word in the ENTIRE raw
  // input as a salt candidate against our extracted initCodeHash. Safe and
  // free — pure local computation, no network calls, no guessing by eye.
  console.log("\nScanning all 32-byte words in calldata as salt candidates…");
  let found = false;
  for (let i = 2; i + 64 <= input.length; i += 2) {
    const word = `0x${input.slice(i, i + 64)}` as Hex;
    if (word.length !== 66) continue;
    const addr = create2Address(ARACHNID, word, initCodeHash);
    if (addr === TARGET) {
      console.log(`*** MATCH FOUND *** salt=${word} at byte offset ${(i - 2) / 2}`);
      found = true;
    }
  }
  if (!found) console.log("No matching salt found among calldata words — creationCode extraction may be off, or salt isn't in this tx's calldata verbatim.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
