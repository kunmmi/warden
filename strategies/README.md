# write your own bot

Your strategies live in **`~/.warden/strategies/`** — outside the install,
so upgrades and reinstalls never touch them. Scaffold one:

```bash
warden strategy new my-bot
# edit ~/.warden/strategies/my-bot.mjs, select "my-bot" in /settings — done
```

(This folder in the package only ships the example + this doc; `warden
onboard` copies them into your home folder.)

## The contract

```js
export default {
  name: "my-bot",
  tick(snapshot, ctx) {
    // return an array of intents (or a Promise of one); [] = do nothing
  },
};
```

No imports needed — `ctx` injects the verified registry and helpers:
`ctx.tokenBySymbol.SOL`, `ctx.CASH.USDC`, `ctx.JUPITER.programId`,
`ctx.STOCK_TOKENS`, and `ctx.usdg(25)` → `25_000_000n`.

A swap intent:

```js
{ kind: "swap", target: ctx.JUPITER.programId,
  sellToken, buyToken,        // base58 mints — case-sensitive, never re-case
  sellAmountRaw,              // raw units of sellToken
  notionalUsdg }              // what the policy caps judge (USDC at 6dp)
```

`snapshot` gives you `cashUsdg`, `holdings` (per-symbol raw balance + USDC
value + staleness), `prices` (12dp USD, DexScreener crossed with Jupiter,
stale-flagged), `pausedTokens`, `staleFeeds`, `networkUp`, `spendHeadroomUsdg`
and `perTradeCapUsdg`. Units: USDC = 6dp bigint, token balances = the token's
own decimals, prices = 12dp bigint.

See [example-dip-buyer.mjs](./example-dip-buyer.mjs) for a fully commented
walkthrough including a sell intent.

## What you can rely on

- **Hot reload** — save the file, it applies on the next tick. No restarts.
- **Crash isolation** — a thrown tick or malformed intent skips the tick with
  the reason in the dashboard activity feed. The worker never dies on your bug.
- **The policy wall still applies** — every intent is shape-validated, then
  passes the policy layer (per-trade/daily/ops caps, drawdown breaker,
  allowlists). In live mode it then faces the exit-route check, a Jupiter
  quote, transaction inspection and simulation before anything is signed.
  Your strategy proposes; deterministic code disposes.

## What you cannot rely on

- **Strategies are not sandboxed.** The file is plain Node code, loaded with a
  real `import()`. It can read `~/.warden/grant.json` — which contains the
  agent wallet's secret key — and make network calls. The caps bound what the
  *trades* can do, not what the *file* can do. Only run strategies you wrote
  or have read. The caps themselves are enforced by the worker, not on-chain;
  the amount funded to the wallet is the real maximum loss.

## Rules of the house

- Strategy names are plain tokens (`[A-Za-z0-9_-]`) — the filename is the name.
- Never put API keys in a strategy file; use `/settings`.
- Mints are case-sensitive base58 — never lowercase or uppercase them.
- Jupiter's program id is the only swap target the policy allows; an intent
  naming anything else is refused.
