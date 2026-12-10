# Progress report

Last updated: 2026-10-12 (Solana port: core, worker, CLI, packaging and docs). Update this file whenever a roadmap step's status changes — it's the single source of truth for "where are we right now," so ROADMAP.md doesn't need editing just to reflect status.

## Snapshot

| Phase | Status |
|---|---|
| Phase 0 — Governance docs | Done |
| Phase 1 — v0 paper-trading skeleton | Done |
| Phase 2 — BSC trust layer (ERC-4337 wall, PancakeSwap, contracts) | **Superseded and removed** by the Solana port — see [DECISIONS.md](DECISIONS.md) D011 |
| Phase 3 — Solana port | In progress — see below |

## Phase 3 — Solana port (2026-10-12)

| Step | Status | Notes |
|---|---|---|
| `packages/core` | Done | Cluster labels 101 / 103, base58 address helpers, USDC cash leg (6dp), token registry (SOL, JUP, JTO, BONK, WIF, PYTH), `StoredGrant` for a local hot keypair, wall/grant definitions, settings, 12-decimal prices |
| `worker` | Done (see open items) | Jupiter venue, transaction inspector, executor gauntlet, DexScreener + Jupiter price cross-check, policy, paper engine; live trading off by default |
| `cli`, packaging, docs | Done | Solana RPC + Solscan helpers; `doctor`, `status`, `onboard`, `wallets`; `recover export` / `recover sweep <addr>`; dependencies trimmed to `@solana/web3.js`, `@solana/spl-token`, `bs58`; README and docs rewritten |
| `web` | In progress (separate effort) | Web typecheck does not pass until the port lands |
| `mobile`, `site` | Not started | Still carry BSC-era code and copy |
| Live verification with small funds | **Not done** | See open items |
| Money-path security review | **Not done** | See ROADMAP step 6 |

### Verified so far

- `warden doctor` against a throwaway paper-mode home: Solana RPC `getHealth`/`getSlot` answered; Jupiter lite-api returned a SOL → USDC quote; DexScreener returned SOL pairs; the grant's secret key was confirmed to derive its wallet via the worker's `keypairFromGrant`.
- `warden status` reads SOL and USDC balances through JSON-RPC (`getBalance`, `getTokenAccountsByOwner`, `jsonParsed`).
- `warden recover export` refuses to run without a typed confirmation (and refuses without a terminal).
- Worker typecheck is clean. The worker test suite was 515 passing / 1 failing at the time of writing: `worker/src/quarantine.test.ts` ("falls back to a truthful reason when the guard didn't give one") still expects the old text `no Chainlink feed`.

### Open items

- **No live mainnet run has been recorded.** The full gauntlet (exit-route check, quote, inspection, simulation, send) is unit-tested and its pre-send steps are exercised by `warden selftest`, but a real swap with owner-chosen small funds still needs to be run and written up here.
- The transaction inspector relies on instruction layouts (System, SPL Token, the Jupiter route-instruction tail). Record the check against real Jupiter transactions with sources (VERIFICATION.md).
- Public RPC throttling: 1-minute ticks need a private RPC in practice.
- Stale BSC wording remains in places outside this change's scope: `worker/src/strategies/trencher.ts` comments, the Telegram `/transfer` help text, `packages/core/src/gateway.ts` TODOs, `gateway/` (EVM-only, not ported), `mobile/`.

## BSC-era history (superseded)

The detailed phase logs for the BSC build (the Kernel/Pimlico wall port, PancakeSwap execution, BSC testnet live verification, the Robinhood-reference rebrand sweep and the dead-venue cleanup) described a design that no longer exists in this tree. They are preserved in git history and in the superseded entries D003–D010 of DECISIONS.md. Summary: the BSC build reached unit-tested ERC-4337 session-key execution against PancakeSwap v3 and a Solidity drawdown-breaker; its safety claim was on-chain enforcement. The Solana port replaces that claim with funding discipline plus worker-side enforcement.

## Open verification items (blocking)

See "Open items" above. None may be marked done in ROADMAP.md while it is open.

## How to update this file

Update the table row when a step's status changes, move the sources for anything newly verified into DECISIONS.md, and keep "Open items" honest — remove an item only when its evidence is written down.
