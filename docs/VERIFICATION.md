# Verification protocol — how Warden avoids harmful assumptions

Status: active · applies to every contributor, human or AI, on this project.

## Why this document exists

This codebase moves other people's money. A confidently-stated wrong mint address, wrong decimal count, or wrong "yes this service supports X" is not a bug like a typo — it is a path to losing funds. This document is the mechanical process that stands between "sounds right" and "is verified," for anything that touches money, cluster identity, or trust claims.

## The rule

**Any factual claim in code, docs, or discussion that falls into one of the categories below must be tagged with a confidence level and a source, before it is relied on.**

Categories requiring verification:
- Program ids, token mints, and any other address (all base58 and **case-sensitive** — copy them, never retype or re-case them)
- Cluster labels, RPC endpoints, explorer URLs
- Token decimals, symbols, freeze/mint authorities, or supply mechanics
- Third-party service claims ("Jupiter's API returns X", "DexScreener covers pair Y", "this RPC supports method Z")
- Fee, rent and compute-unit constants (e.g. the SOL fee reserve, the swap rent allowance)
- Instruction layouts the transaction inspector decodes (System, SPL Token, Jupiter route tail)
- Anything inherited from merrymen or the earlier BSC port that is *assumed* to also be true on Solana

## Confidence levels

| Level | Meaning | Where it may appear |
|---|---|---|
| **VERIFIED** | Checked directly against a primary source: official docs, a block explorer (Solscan), an on-chain read (`getAccountInfo`, a mint's `decimals`), a live API response, or the project's own test suite. Source is cited inline. | Production code, PRD, DECISIONS.md |
| **ASSUMED** | Carried over or inferred by analogy. Must be explicitly labeled as such in code comments and in DECISIONS.md. | Draft PRs only — must be resolved to VERIFIED or REJECTED before merge to main |
| **UNVERIFIED — BLOCKING** | A known gap, flagged and not yet checked. Blocks the step that depends on it. | TODO markers, PROGRESS.md open items |

## How to verify (in order of preference)

1. **On-chain read**: query the account directly (`getAccountInfo` returns the expected owner program; a mint's parsed data shows the expected `decimals` and authorities) against a public Solana RPC. This is the strongest evidence — it doesn't depend on a doc being up to date.
2. **Live API response**: for third-party services, call the endpoint and record what it returned and when (e.g. `warden doctor` fetches a real Jupiter quote and a DexScreener pair list).
3. **Primary source docs**: the protocol's own official documentation or repository — not a blog post, not a tutorial, not a forum answer.
4. **Explorer verification**: Solscan's page for the specific address, confirming it is what it is claimed to be.
5. **Cross-reference**: if two independent primary sources agree, confidence rises; if they disagree, treat as UNVERIFIED — BLOCKING until resolved, never average or guess.

**What does not count as verification**: a web search summary alone, a claim carried over from merrymen or the BSC port without checking it applies to Solana, or "this is standard practice so it's probably the same." Mints that look similar are different accounts; only the exact string counts.

## Where this shows up in practice

- Every new address, mint or program id added to `packages/core/src/`, `worker/src/venues/*` or the CLI must have a corresponding entry in [DECISIONS.md](DECISIONS.md) (or a decision it falls under) with its confidence level and source.
- Code comments on such constants use the tag format: `// VERIFIED <date>: <source url or on-chain check performed>` or `// ASSUMED — <why>, not yet checked`.
- PROGRESS.md's "open verification items" section is the running list of everything still ASSUMED or UNVERIFIED — it must be empty before a step is marked done in ROADMAP.md.
- When the assistant is not sure whether something is verified or assumed, it says so explicitly rather than presenting it as fact — this is a standing project rule, not a one-time reminder.

## Already-verified facts

See [DECISIONS.md](DECISIONS.md) for the log. The BSC-era facts (EntryPoint, Kernel factory, PancakeSwap addresses, BSC USDT decimals) are kept there as history only; none of them applies to the Solana build.

For the Solana build, as of 2026-10-12: Jupiter's `lite-api.jup.ag` quote endpoint answered a SOL → USDC quote (HTTP 200) and DexScreener returned SOL pairs when called by `warden doctor`; the Solana public RPC answered `getHealth`/`getSlot`. Items still to record with sources as the live run happens: the inspector's decoded instruction layouts against real Jupiter transactions, and the Jupiter route-instruction tail layout it relies on (see [PROGRESS.md](PROGRESS.md)).
