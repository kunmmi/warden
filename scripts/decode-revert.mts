import { decodeErrorResult, decodeAbiParameters, type Hex } from "viem";

const ABI = [
  {
    type: "error",
    name: "FailedOpWithRevert",
    inputs: [
      { name: "opIndex", type: "uint256" },
      { name: "reason", type: "string" },
      { name: "inner", type: "bytes" },
    ],
  },
] as const;

const raw = process.argv[2] as Hex;
const decoded = decodeErrorResult({ abi: ABI, data: raw });
console.log("opIndex:", decoded.args[0]);
console.log("reason:", decoded.args[1]);
console.log("inner:", decoded.args[2]);
console.log("inner length:", ((decoded.args[2] as string).length - 2) / 2, "bytes");
if ((decoded.args[2] as string).length > 2) {
  console.log("inner selector:", (decoded.args[2] as string).slice(0, 10));
}
