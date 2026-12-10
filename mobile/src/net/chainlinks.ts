import {
  SOLANA_MAINNET,
  chainForId,
  explorerAddressUrl,
  explorerFor,
  explorerTokenUrl,
  explorerTxUrl,
} from "@warden/core";

/**
 * Explorer + RPC endpoints, taken from the shared chain definition.
 *
 * Read from packages/core rather than typed here so the phone cannot end up
 * pointing at a different cluster — or a stale explorer — than the worker and the
 * dashboard. Links are built with the core helpers because Solscan spells the
 * cluster as a query suffix (`?cluster=devnet`), which a hand-built
 * `${EXPLORER}/tx/${sig}` would silently drop.
 */
export const CHAIN_ID = SOLANA_MAINNET;
export const EXPLORER = explorerFor(CHAIN_ID);
/** Public RPC; rate-limited. The phone only uses it to name a cluster, never to trade. */
export const RPC_URL = chainForId(CHAIN_ID).rpcUrl;

export const txUrl = (signature: string, chainId: number = CHAIN_ID) => explorerTxUrl(chainId, signature);
export const addressUrl = (address: string, chainId: number = CHAIN_ID) => explorerAddressUrl(chainId, address);
export const tokenUrl = (mint: string, chainId: number = CHAIN_ID) => explorerTokenUrl(chainId, mint);
