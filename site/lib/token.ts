/**
 * The $WARDEN contract address, once it exists. Deliberately null until the
 * real deploy lands — a placeholder-looking hex string on a page people use
 * to verify what to trust would be worse than an honest "not yet".
 *
 * NOTE: $WARDEN is a BEP-20 on BNB Chain. It is NOT a Solana token and is not
 * needed to run warden (which trades on Solana). Never hand-type a value here
 * and never put a Solana address here.
 */
export const WARDEN_TOKEN_ADDRESS: `0x${string}` | null = null;

export const BSCSCAN_TOKEN_URL = (address: string) => `https://bscscan.com/token/${address}`;
