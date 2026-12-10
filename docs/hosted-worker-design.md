# Hosted multi-tenant worker — design (SUPERSEDED, not ported)

Status: **superseded by the Solana port** ([DECISIONS.md](DECISIONS.md) D011). Hosted mode is a non-goal in [PRD.md](PRD.md) §4.2. The previous 500-line version of this document designed a hosted worker around the BSC build's ERC-4337 / ZeroDev Kernel session keys and a Pimlico bundler, and analysed what a hosted wall would need to be safe. That design no longer applies to this tree and is preserved in git history (`git log -- docs/hosted-worker-design.md`).

## Why it does not carry over

The BSC design's central question was how to host a *narrowed, on-chain-bounded* session key. On Solana the agent holds a **plain hot keypair** and the caps are enforced by the worker's own code. A hosted worker would therefore hold a key whose full balance an attacker (or the host operator) could spend, with no chain-side wall behind it. That is a different and worse custody model than the self-hosted one and would need a fresh design, not a port — including a decision on whether to host at all.

## What would survive into a future design

These points were not specific to the EVM wall and remain true:

- **One OS process per tenant under a supervisor**, with a scrubbed environment so tenants never inherit the platform's API keys (`worker/src/settings.ts` falls back to `process.env`).
- **Heartbeat-based liveness** must tolerate a slow RPC or confirmation without killing a healthy worker mid-trade.
- **Custom strategy files are arbitrary code** (plain `import()`, no sandbox) — hosting them is remote code execution, so a hosted offering must refuse them.
- **Settings that take URLs** (RPC, LLM base URL, transcription base) are SSRF vectors when hosted and would need a provider allowlist; PC-control and shell settings must not exist in a hosted build.
- **No performance fee on a hosted product** without counsel having cleared it; keep the high-water-mark ledger accruing in shadow.

If hosting is ever revisited, start from [PRD.md](PRD.md) §2 (what the product does and does not guarantee) and write the custody model first.
