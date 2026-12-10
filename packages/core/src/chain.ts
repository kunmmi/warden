/**
 * Solana constants.
 *
 * Solana has no numeric chain id. The integers below are warden's own labels for
 * a cluster, kept as numbers because the store, the grant file and the dashboard
 * all carry a `chainId` column that predates this port. 101 / 103 follow the
 * ids the wallet-standard `solana:` namespace uses informally for mainnet-beta
 * and devnet.
 */

export const SOLANA_MAINNET = 101;
export const SOLANA_DEVNET = 103;

export interface SolanaCluster {
  id: number;
  /** Cluster name as Solana explorers spell it in `?cluster=`. */
  name: "mainnet-beta" | "devnet";
  label: string;
  testnet: boolean;
  /** Public RPC. Rate-limited — a private RPC (Helius, Triton…) is advised for 1-minute ticks. */
  rpcUrl: string;
  nativeSymbol: "SOL";
}

export const solanaMainnet: SolanaCluster = {
  id: SOLANA_MAINNET,
  name: "mainnet-beta",
  label: "Solana",
  testnet: false,
  rpcUrl: "https://api.mainnet-beta.solana.com",
  nativeSymbol: "SOL",
};

export const solanaDevnet: SolanaCluster = {
  id: SOLANA_DEVNET,
  name: "devnet",
  label: "Solana Devnet",
  testnet: true,
  rpcUrl: "https://api.devnet.solana.com",
  nativeSymbol: "SOL",
};

/** Resolve a cluster from a grant/selector id. Anything that isn't devnet is mainnet. */
export function chainForId(id: number): SolanaCluster {
  return id === SOLANA_DEVNET ? solanaDevnet : solanaMainnet;
}

const EXPLORER = "https://solscan.io";

function clusterSuffix(chainId: number): string {
  return chainId === SOLANA_DEVNET ? "?cluster=devnet" : "";
}

/** Explorer base URL (Solscan). Cluster is a query suffix, so use the helpers below to build links. */
export function explorerFor(_chainId: number): string {
  return EXPLORER;
}

export function explorerTxUrl(chainId: number, signature: string): string {
  return `${EXPLORER}/tx/${signature}${clusterSuffix(chainId)}`;
}

export function explorerAddressUrl(chainId: number, address: string): string {
  return `${EXPLORER}/account/${address}${clusterSuffix(chainId)}`;
}

export function explorerTokenUrl(chainId: number, mint: string): string {
  return `${EXPLORER}/token/${mint}${clusterSuffix(chainId)}`;
}

/** Lamports per SOL. */
export const LAMPORTS_PER_SOL = 1_000_000_000;

/**
 * Lamports kept back so the hot wallet can always pay fees and rent. A swap
 * that would spend the last of the SOL strands every other position (no fee,
 * no exit), so SOL is never traded below this floor.
 */
export const SOL_FEE_RESERVE_LAMPORTS = 10_000_000; // 0.01 SOL

/** Data-source identifiers. */
export const DATA = {
  dexScreenerChainId: "solana",
  geckoTerminalSlug: "solana",
} as const;

/** Public, keyless endpoints. Both are free tiers with rate limits. */
export const ENDPOINTS = {
  /** Jupiter swap API v1 (quote + swap tx builder). */
  jupiterApi: "https://lite-api.jup.ag/swap/v1",
  dexScreenerApi: "https://api.dexscreener.com",
} as const;
