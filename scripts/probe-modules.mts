import { createPublicClient, http } from "viem";
import { chainForId } from "../packages/core/src/index.js";

const chain = chainForId(97);
const pc = createPublicClient({ chain, transport: http(process.env.PROBE_RPC_URL) });

const modules = {
  "TimestampPolicy (called successfully in the trace)": "0xB9f8f524bE6EcD8C945b1b87f9ae5C192FdCE20F",
  "RateLimitPolicy": "0xf63d4139B25c836334edD76641356c6b74C86873",
  "sudo/permission signer module (isValidSignature target)": "0x845adB2c711129d4F3966735eD98A9F09Fc4ce57",
} as const;

for (const [name, addr] of Object.entries(modules)) {
  const code = await pc.getCode({ address: addr as `0x${string}` });
  console.log(`${name} (${addr}): ${code && code !== "0x" ? `DEPLOYED (${(code.length - 2) / 2}B)` : "*** MISSING ***"}`);
}
