# Warden — product requirements document

Status: v0.2 (Solana) · owner: Kunmi · v0.1 (BSC) written 2026-08-04, rewritten for the Solana port 2026-10-12 — see [DECISIONS.md](DECISIONS.md) D011

## 1. What this is

Warden is a self-hosted trading agent for Solana, forked and adapted from [merrymen](https://github.com/millw14/merrymen). It runs on the user's own machine, holds no keys on a third-party server, and is steered from Telegram and a local dashboard. An LLM strategist (or a deterministic strategy) proposes trades; deterministic code decides what is allowed, and every live swap is quoted, inspected and simulated before it is signed.

## 2. Why

First-party or custodial trading bots require trusting someone else's server, keys, and discretion. Warden inverts that: the agent runs locally with a key the user holds, and the user's exposure is bounded by an amount they chose.

**What this does and does not guarantee.** The agent is a plain local hot keypair. Spending caps are enforced by warden's worker code, not by the chain, so they protect against bugs, runaway strategies and bad model output but not against someone who controls the worker process. The only hard bound on loss is the balance funded to the agent address. The product must say this plainly everywhere it describes safety.

## 3. Who it's for

A single self-hosting user who wants an automated Solana trading agent without giving up custody of funds, who understands that a hot wallet should hold only what they can afford to lose, and who is comfortable running a local Node process and a Telegram bot.

## 4. Core requirements

### 4.1 Must-haves
- Runs entirely on the user's machine; no cloud custody of keys or funds.
- **Paper by default.** Live trading is off until the owner sets `liveTradingEnabled`; paper mode uses real live prices and simulated fills with zero funds.
- Strategist/strategies propose buy/sell/hold against real market data (DexScreener, cross-checked against Jupiter, with a liquidity floor and a divergence guard).
- Real execution through Jupiter only, gated by the policy wall and a safety gauntlet: exit-route check, quote, price-impact and slippage ceilings, transaction inspection (allowlisted programs and amounts), simulation, then sign and send.
- A SOL fee reserve is never traded away.
- Kill switch that stops the worker and archives the wallet; funds can always be recovered (`warden recover export | sweep`).
- Telegram control: status, trade commands, alerts, daily digest.
- Honest scoreboard; performance fee accrues only above the high-water mark.

### 4.2 Non-goals (explicitly out of scope unless revisited)
- Multi-user / hosted / SaaS mode. Single-user, self-hosted only (see the superseded [hosted-worker-design.md](hosted-worker-design.md)).
- On-chain enforcement of caps (no smart account, no custom program). See D011.
- Arbitrary long-tail tokens without the owner opting in: the curated registry is small; anything else is added by the owner and subject to the liquidity floor.
- Other venues or chains.

## 5. Constraints and hard rules

- **No financial credentials, private keys, or seed phrases are ever entered by, transmitted through, or stored by the assistant during development.**
- **No claim about an address, mint, decimal count, or third-party service ships without a cited, checkable source.** See [DECISIONS.md](DECISIONS.md) and [VERIFICATION.md](VERIFICATION.md).
- Real-money execution is a one-way door: see [CODING_RULES.md](CODING_RULES.md) §7.
- Addresses are base58 and case-sensitive. They are never case-folded.

## 6. Success criteria

- A fresh install, following the README, boots a worker that paper-trades at live Solana prices, controllable from Telegram, with nothing signed.
- `warden doctor` and `warden selftest` pass: RPC reachable, Jupiter quote obtained, transaction inspected and simulated, grant key matches its wallet.
- With explicit owner opt-in, the same agent trades live on mainnet-beta, every swap having passed the gauntlet, and `warden recover sweep` returns the funds.

## 7. Related documents

- [ROADMAP.md](ROADMAP.md) — phased delivery plan
- [PROGRESS.md](PROGRESS.md) — living status tracker
- [DECISIONS.md](DECISIONS.md) — decision log with sources
- [VERIFICATION.md](VERIFICATION.md) — the anti-assumption protocol
- [CODING_RULES.md](CODING_RULES.md) — engineering rules
