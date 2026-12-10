# Roadmap

Status: tracks against [PRD.md](PRD.md). Live status lives in [PROGRESS.md](PROGRESS.md) — this file is the plan, that file is the state.

## Done (history)

- **Phase 0 — Governance:** PRD, roadmap, progress tracker, decision log, verification protocol, coding rules.
- **Phase 1 — v0 paper-trading skeleton** (fork of merrymen, rebrand, paper fills, Telegram, strategist).
- **Phase 2 — BSC trust layer** *(superseded and removed by the Solana port, D011)*: ERC-4337 / ZeroDev Kernel session-key wall, PancakeSwap v3 execution, and the `BreakerRegistry` / `KernelBreakerPolicy` contracts. The `contracts/` directory no longer exists. Details remain in git history and the superseded entries in DECISIONS.md.

## Phase 3 — Solana port

1. [x] `packages/core`: cluster constants (101 mainnet-beta / 103 devnet), base58 address helpers, USDC cash leg, token registry, grant and wall definitions, settings, 12-decimal prices.
2. [x] `worker`: local hot keypair (`StoredGrant`), Jupiter venue (quote → inspect → simulate → sign → send), transaction inspector, DexScreener + Jupiter price cross-check, policy, paper engine, live-off-by-default.
3. [x] `cli`, packaging and docs: Solana RPC/Solscan helpers, `doctor` / `status` / `onboard` for Solana, `recover export | sweep`, dependency cleanup, docs rewritten.
4. [ ] `web` port (in progress separately), `mobile` and `site`.
5. [ ] **Live verification with small funds** — a recorded run of the full gauntlet on mainnet-beta with an amount the owner can lose. Until this is recorded in PROGRESS.md, treat live mode as unproven.
6. [ ] Security review pass of the money path: `worker/src/executor.ts`, `worker/src/venues/jupiter.ts` (the inspector), `worker/src/policy.ts`, and key handling in `grant.json` / `recover-cli.ts`.
7. [ ] Remove or port the leftovers outside the core path (`gateway/` is EVM-only and unported; stale comments in `worker/src/strategies/trencher.ts`).

**Exit criteria:** PRD §6 met, step 5 recorded, step 6 complete.

## Later (not scoped)

- A hardware-wallet or isolated-signer mode, so the hot key is not on the same machine as the PC-control surface.
- Other Solana venues behind the same inspector, only with a decision entry per program id.
- A mobile app port.

Each phase's items get re-evaluated against the PRD before starting — this roadmap is not a commitment to build everything listed if the PRD's non-goals change.
