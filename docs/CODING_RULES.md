# Coding rules

These apply on top of, not instead of, [VERIFICATION.md](VERIFICATION.md) — verification governs facts, this governs how code gets written and merged.

## 1. No unverified constants in production code paths

Any address, mint, program id, decimal count, or fee/rent constant that reaches `worker/`, `packages/core/`, or anything the desktop/web app ships must be tagged `// VERIFIED <date>: <source>` per VERIFICATION.md, or the code must not merge to `main`. `ASSUMED`-tagged constants may exist in a feature branch but block that branch's merge.

## 2. Reuse existing patterns; don't invent new ones without reason

Where merrymen already solved a problem in a chain-agnostic way (Telegram command parsing, strategist decision loop, paper-fill simulation, soul/memory persistence), port the pattern rather than redesigning it. Deviating from an existing, working pattern needs a DECISIONS.md entry explaining why.

## 3. Money-path changes get the highest scrutiny

Anything touching `worker/src/executor.ts`, the transaction inspector in `worker/src/venues/jupiter.ts`, `worker/src/policy.ts`, `packages/core/src/wall.ts`, key handling in `grant.json` or `recover-cli.ts`, or signing logic:
- Is read alongside the in-file comments first — they document real failure modes. Understand why a line exists before touching it.
- Never widens a permission (a new allowed program, a raised allowance, a loosened cap, a new transfer path) without an explicit, separate decision entry and a stated reason.
- Fails closed: an instruction or program the inspector does not recognise aborts the trade; it is never skipped.
- Gets a test asserting the exact new shape, not just "it still works".
- Never logs, prints, or passes a secret key on a command line or in an environment variable.

## 4. No silent scope creep

If implementation reveals that a "simple config swap" is actually a redesign, stop, write a DECISIONS.md entry, and surface it before continuing, rather than quietly absorbing the extra scope into the current step.

## 5. Say "I don't know" out loud

If a claim can't be verified with the sources available (rate-limited API, docs page down, ambiguous on-chain read), the code/PR/response says so explicitly — an `UNVERIFIED — BLOCKING` marker, not a best-guess presented as fact. This applies equally to the assistant and to human contributors.

## 6. Every merged step updates PROGRESS.md

A roadmap step is not done until PROGRESS.md reflects it and any verification items it depended on have moved to DECISIONS.md's verified section. "The code works" and "the paper trail says it works" are both required.

## 7. Real funds are a one-way door

No change to a code path that can move real money (not paper-simulated) merges until: the policy and inspector test suites pass, the kill switch and `warden recover` have been manually exercised, and the ROADMAP's security review of the money path is complete. Live trading stays off by default in every release; nothing in the software, installers or docs may enable it on the owner's behalf. This is a hard gate, not a target.

## 8. Be honest about what is enforced where

Do not describe the caps as on-chain, "contract-enforced" or "non-custodial by design". They are enforced by warden's worker; the chain does not check them, and the funded balance is the only hard bound on loss. Docs, UI copy and Telegram text must say so.
