/**
 * Program ids the agent is allowed to invoke.
 *
 * On Solana the "target" of a swap is a program, not a router contract. The
 * policy layer's target allowlist (worker/src/policy.ts) is checked against
 * these. Every entry is a standing licence for the agent to send transactions
 * to that program, so the list stays as short as the trading path allows.
 */

/** Jupiter aggregator v6 — the only swap venue. Routes through Raydium, Orca, Meteora, Pump.fun graduates and others. */
export const JUPITER = {
  /** Jupiter Aggregator v6 program id. */
  programId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
  docs: "https://dev.jup.ag/docs",
} as const;

/** Core Solana programs a swap or transfer transaction legitimately touches. */
export const SOLANA_PROGRAMS = {
  system: "11111111111111111111111111111111",
  token: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  token2022: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
  associatedToken: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
  computeBudget: "ComputeBudget111111111111111111111111111111",
} as const;
