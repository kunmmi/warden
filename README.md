<p align="center">
  <img src="web/public/wardenlogo.png" alt="warden — autonomous trading agents for Solana" width="360" />
</p>

<p align="center">
  <a href="https://github.com/kunmmi/warden"><b>Repo</b></a> ·
  <a href="https://github.com/kunmmi/warden/releases">Releases</a> ·
  <a href="https://github.com/kunmmi/warden/issues">Issues</a>
</p>

# warden

**Trading agents with a bounded worst case.** warden is a self-hosted band of
agents for **Solana**. Your keys never leave your machine, the agent trades a
curated basket through **Jupiter** inside caps you set, and the most it can ever
lose is **what you chose to fund it with**. You name your merryman, chat with it
and steer it from Telegram (it can even run your PC), and watch every trade on a
local dashboard.

**The five promises** (and what each one honestly means):

1. **Your keys, bounded by what you fund.** The agent is a local hot wallet. Its
   key is minted and stored on your machine and never transmitted. The caps are
   enforced by warden's own code, *not* by the chain — so the real, hard limit on
   loss is the balance you sent to the address. Fund only what you can lose.
2. **Every swap is quoted, inspected and simulated first.** A Jupiter quote, a
   decode-and-allowlist of the exact transaction, and an on-chain simulation all
   have to pass before anything is signed.
3. **Fees only above the high-water mark.** A performance fee accrues only on
   profit above your previous peak (accrual-only; nothing is ever taken from
   your wallet by warden).
4. **An honest scoreboard.** Paper and live results are labelled as what they
   are, and a price warden can't trust is shown as *unpriced*, not guessed.
5. **Paper by default.** Out of the box nothing signs. Every approved trade is a
   simulated fill at live prices until *you* turn live trading on.

**The one rule of the house:** the model proposes, deterministic code disposes.
No model — the strategist, a Telegram message, a voice note — ever constructs a
transaction, moves funds, or touches your PC without passing a closed, typed
command set and the policy wall. That is the product; everything below is built
on top of it.

## What warden is not

- It is **not** non-custodial-by-contract. There is no smart account and no
  on-chain spending limit on Solana for a plain keypair. A compromised or buggy
  worker process on your machine could spend everything in the agent wallet.
  See [Security model](#security-model-and-its-limits).
- It is **not** alpha. Nothing here knows which token goes up. Strategies are
  disciplined ways to act, and most trading loses money.

---

## Architecture

A TypeScript monorepo wired around one venue. **There are no smart contracts.**

- **`packages/core`** — cluster constants, the curated token registry, the grant
  and policy-wall definitions, settings types and shared helpers.
- **`web`** — Next.js dashboard: onboarding, create-wallet/grant flow, live
  positions, trade record, kill switch, scoreboard, settings + all APIs.
- **`worker`** — the Node runtime: grant sync → strategy tick → policy check →
  quote → inspect → simulate → sign → send → record, plus the Telegram bridge
  and the PC-control layer.
- **`cli`** — the `warden` command (`onboard`, `start`, `doctor`, `status`,
  `recover`, …).
- **`desktop`** — an Electron wrapper for a one-click Windows install (bundles
  Node, tray control).

**Execution** is **Jupiter** only (it routes across Raydium, Orca, Meteora and
the rest). **Prices** come from **DexScreener**, cross-checked against Jupiter's
price API; a token is refused a price when its deepest pool is thinner than your
floor or the two sources disagree by more than your tolerance (see the
configuration table). Prices are carried as 12-decimal fixed-point integers.

**On the fork.** warden is a port and re-architecture of an upstream project,
`merrymen`. It began as an EVM port (BNB Smart Chain, ERC-4337) and was ported
again to Solana — see [docs/DECISIONS.md](docs/DECISIONS.md) (D011). The agent
shell, strategies, Telegram bridge, paper engine and dashboard carry over; the
chain layer (account, venue, pricing, tx safety checks) is new.

---

## The workflow, end to end

1. **Install** it (one line — installs Node too if you need it).
2. **`warden onboard`** (optional) — RPC URL, Jupiter key, strategy, basket.
3. **`warden start`** — opens the dashboard at `localhost:3100` and starts the
   24/7 worker. You are in **paper mode**.
4. **Create your agent wallet** at `/grant` — warden mints a fresh Solana
   keypair, you set the caps and expiry.
5. **Watch it paper-trade** for as long as you like.
6. **(optional) Go live** — fund the wallet and flip the live switch. See
   [Live trading](#live-trading).
7. **(optional) Link Telegram.**

Everything lives in **`~/.warden`** (`settings.json`, `grant.json`, `warden.db`,
your strategies, your merryman's soul). The install is disposable; upgrades never
touch your data. Upgrade any time with `warden update`.

> **A naming leftover.** Cash is **USDC** (Circle, 6 decimals). Parts of the
> code, UI, settings keys and Telegram text still say `usdg` — in this codebase
> that is just the name of "a dollar amount at 6 decimals". Same unit as USDC
> raw amounts; no scaling.

**Paper mode.** Approved intents fill at *live* prices (DexScreener, crossed
with Jupiter) minus configured slippage as honest friction, recorded to the real
ledger as paper trades. The whole loop — the strategist, chat `/buy`, P&L,
pings, the journal — works with zero funds.

---

## 1 · Install

Self-hosted, terminal-first. Install once, run from anywhere. No clone.

**No Node yet? One line does everything** — installs Node if missing, then
warden, and puts it on PATH:

```powershell
# Windows (PowerShell)
irm https://raw.githubusercontent.com/kunmmi/warden/main/install.ps1 | iex
```
```bash
# macOS / Linux
curl -fsSL https://raw.githubusercontent.com/kunmmi/warden/main/install.sh | bash
```

**Already have Node 22.12+?**

```bash
npm install -g github:kunmmi/warden   # install from the repo — see the warning below
warden setup                          # checks node / npm / PATH, prints exact fixes
warden onboard                        # optional wizard: RPC URL, Jupiter key, strategy, basket
warden start                          # dashboard at localhost:3100 + the worker
```

> ⚠️ **Install from the repo, never from the npm name.** Nothing is published to
> npm under a warden-owned name. `npm i -g warden` installs an **unrelated
> stranger's package**, and `npm i -g merrymen` installs the upstream project
> this was forked from — neither is this software. `github:kunmmi/warden` (or the
> one-liners above) is the only correct install, and for the same reason there is
> no `npx` shortcut to recommend.

Requires **Node 22.12+**. `warden setup` diagnoses the two things that trip people
up — an old Node, and npm's global-bin folder missing from PATH.

> **`warden: command not found`?** npm's global-bin folder isn't on PATH. Add it
> once:
> - **Windows:** `[Environment]::SetEnvironmentVariable("Path", [Environment]::GetEnvironmentVariable("Path","User") + ";$env:APPDATA\npm", "User")` then reopen the terminal
> - **macOS/Linux:** put `$(npm prefix -g)/bin` on your `PATH` (in `~/.zshrc` / `~/.bashrc`)

> **Windows: `running scripts is disabled on this system` / `PSSecurityException`?**
> PowerShell's default `Restricted` policy blocks npm's and warden's `.ps1`
> shims. The installer relaxes it for you; if you installed earlier, run once
> (no admin, current user only): `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.
> Or just call `warden.cmd …` (or use cmd.exe / Git Bash) to skip the policy.

**Rather not use a terminal at all?** There's a one-click **Windows desktop app**
that bundles Node, boots the worker + dashboard, and opens it in a native window:
[`warden.Setup.0.1.10.exe`](https://github.com/kunmmi/warden/releases/tag/desktop-v0.1.10).
Closing the window keeps the agent running in the system tray; only **Quit**
stops it.

The dashboard binds to **localhost only** — it has no login and holds your
trading controls, so it isn't reachable from your network. To open it to a
trusted LAN (your phone on home WiFi), start with
`WARDEN_HOST=0.0.0.0 warden start`.

---

## 2 · Create your agent wallet

Open `localhost:3100/grant`. There's nothing to connect — warden generates a
fresh Solana keypair, stores it in `~/.warden/grant.json` (owner-only
permissions, **plain text** — treat it as a hot wallet), and shows you the
address and caps.

- **mainnet-beta** — the only place live trading works (Jupiter has no devnet
  market). Real USDC, real SPL tokens.
- **devnet** — a plumbing sandbox. The grant, caps, policy checks and journal run,
  but a devnet agent can only ever paper-trade.

The caps — per-trade, daily, ops/day, drawdown breaker, expiry — are checked by
the worker's policy before every trade. They stop a bug, a runaway strategy or a
bad model output. **They do not stop an attacker who controls the worker
process**; see [Security model](#security-model-and-its-limits).

---

## Live trading

**Live trading is OFF by default** and warden never turns it on for you. Until
you do, every approved trade is a paper fill and nothing is ever signed.

To enable it:

1. **Decide the amount you can afford to lose** — that number is your real
   maximum loss. Send **only that** to the agent's address (shown at `/grant` and
   in `warden status`): **USDC** for trading plus about **0.05 SOL** for fees.
2. Use a **mainnet-beta** grant, and ideally a **private RPC** (Helius, Triton,
   QuickNode — the public RPC throttles 1-minute ticks). Set it with
   `warden onboard` or in `/settings`.
3. Set **`liveTradingEnabled` to `true`** in `/settings` (or
   `WARDEN_LIVE_TRADING=1`). The worker re-reads settings every tick. To stop,
   set it back to false, hit the dashboard kill switch, or run `warden kill`.
4. Run **`warden doctor`** first — it checks the RPC, a live Jupiter quote,
   DexScreener, that the grant's secret key matches its wallet address, and
   whether live trading is on.
5. Run **`warden selftest`** — a real Jupiter quote, the transaction inspection
   and an on-chain simulation, then it stops. It never sends.

### The safety gauntlet

Every live swap runs this, in order, and fails closed at each step:

1. **Policy caps** (`worker/src/policy.ts`) — per-trade, daily, ops/day,
   drawdown breaker, grant expiry, allowed-token list, paused/stale prices.
2. **Exit-route check** — a buy is refused unless a sell route back to USDC
   exists. A position with no way out is not opened.
3. **Quote** — a Jupiter quote for exactly the approved amount; no route, no
   trade.
4. **Slippage and price-impact ceilings** — `slippageBps` bounds the fill vs the
   quote; a quote whose price impact is above `maxPriceImpactBps` is refused.
5. **Transaction inspection** — Jupiter builds the transaction; warden decodes
   it and refuses anything a swap doesn't need. The fee payer must be the agent
   wallet; only compute-budget, associated-token, System, SPL-Token and the
   Jupiter program may appear; System transfers are capped to the SOL being
   sold plus a small rent allowance; token accounts may only be created for, and
   closed to, the agent wallet; the Jupiter instruction's input amount must
   equal the quote's. Any other program or instruction aborts the trade.
6. **Simulation** — the signed transaction must execute cleanly against current
   chain state.
7. **Send and confirm** — sent once, confirmed at `confirmed` commitment.

Also: **SOL fee reserve** — the wallet always keeps 0.01 SOL that is never
traded away, because a wallet with no SOL for fees cannot sell anything. And
USDC can only be sent out to addresses you pre-registered on the grant
(`withdrawalAddresses`); with none registered the agent cannot transfer at all.

---

## Security model and its limits

- **There is no on-chain enforcement.** The agent wallet is an ordinary keypair
  whose secret is on your disk. warden's worker checks caps before it signs; the
  Solana network does not check them.
- **A hot wallet.** Anyone or anything that can read `~/.warden/grant.json` or
  run code as you can spend the wallet's whole balance — malware, a malicious
  custom strategy file (strategies are plain `import()`ed Node code, not
  sandboxed), a compromised dependency, or a prompt-injected PC-control chain you
  enabled.
- **The amount you fund is the maximum possible loss.** That is the only
  guarantee that does not depend on warden's code being bug-free. Keep the rest of
  your money in a different wallet and top the agent up in small amounts.
- **What the caps and inspection do buy you:** protection against bugs, runaway
  strategies, bad model output, manipulated quotes and a malicious or malformed
  swap transaction from the routing API.
- **Not covered:** an attacker with code execution on your machine; a Jupiter or
  RPC outage mid-trade; token-level risk (rug pulls, freeze authorities, thin
  liquidity) beyond the checks listed above; MEV and sandwiching within your
  slippage tolerance.
- **Getting money out** is always in your hands: see
  [Getting your funds out](#getting-your-funds-out).

---

## 3 · Run it

```bash
warden start      # dashboard (localhost:3100) + the 24/7 worker
warden doctor     # node / RPC / Jupiter / prices / grant key / live flag / db diagnostics
warden status     # wallet, SOL + USDC balances, paper/LIVE, heartbeat, trades, equity
warden selftest   # real quote + inspection + simulation, never sends
warden wallets    # every wallet on this machine (live + archived) + balances
warden kill       # kill switch from the terminal (archives, then deletes the grant)
warden recover    # export the agent key, or sweep its funds to a wallet you control
```

### Getting your funds out

The agent wallet is a plain Solana keypair, so there is no smart-account detour:

```bash
warden recover export                     # prints the secret key (asks you to type a confirmation)
warden recover sweep <your-address> [--yes]   # moves every SPL token + the SOL to <your-address>
```

`export` lets you import the key into Phantom or Solflare; `sweep` does the move
itself. Both work after a kill switch (`warden kill` archives the wallet and its
key under `~/.warden/grants/` first). A sweep is real and irreversible — check the
address. The kill switch only stops the worker; it does not move funds.

warden runs **one agent per install**. To run two wallets at once, give each its
own `WARDEN_HOME` (e.g. `WARDEN_HOME=~/.warden-b warden start`).

The worker's loop each tick: **grant sync → market safety (prices, pauses,
liveness) → strategy proposes → policy check → paper fill or quote → inspect →
simulate → sign → send → record**. It re-reads `~/.warden/settings.json` every
tick, so dashboard changes apply within one tick — connection changes re-arm the
executor, strategy changes rebuild in place; no restart. The dashboard shows
live positions, the trade record, the event feed and a kill switch; the
scoreboard is at `/scoreboard`. The *prove the wall* button runs a battery of
malicious intents through the same deterministic policy code the worker uses —
a check of warden's policy, which (see above) is not on-chain.

---

## 4 · Chat with your merryman (Telegram)

Link a bot and run the band from your phone — natural-language chat plus slash
commands, all inside the same permission walls. Telegram is a **control surface,
never a trade path**: every message is untrusted text that flows through the same
parse → validate → policy wall discipline as the strategist.

```
1. @BotFather → /newbot → copy the token
2. localhost:3100/settings → Telegram → paste token, "test connection", enable
3. Message your bot:  /link <code>   (the one-time code shown in /settings)
   → you're now the owner; only allowlisted chats are obeyed
```

Commands work bare; with **any** AI provider key set in Settings, plain English
does too ("how are we doing?", "pause everything", "ping me when SOL hits 200",
"why did you buy that?"). Voice notes work as well.

| command | does |
|---|---|
| `/status` `/positions` `/pnl` `/trades` | read the live book |
| `/report` · `/brag` · `/why` | daily campfire report · shareable scorecard · explain the last trade |
| `/buy <SYM> <usdc>` `/sell <SYM> <usdc>` | trade (passes the policy wall) |
| `/transfer <address> <usdc>` | send USDC out — only to a registered withdrawal address, **always asks you to `/confirm`** |
| `/alert <SYM> > <price>` `/alerts` `/unalert <n>` | one-shot price alerts |
| `/pause` `/resume` · `/strategy <name>` · `/cap <usdc>` | steer the worker (cap only tightens) |
| `/name <name>` · `/soul` · `/remember <fact>` · `/forget` | name it, see who it is, teach it about you |
| `/wallet` | wallet help (points you at the dashboard and `warden recover`) |
| `/kill` | destroy the grant, stand the band down |
| `/help` | the full list |

**It speaks first, too** (toggle in `/settings`): a ping the moment a trade lands
or the policy turns one back; warnings when the grant nears expiry, drawdown
nears the breaker, or SOL for fees runs low; your price alerts; and a **daily
campfire report** at the hour you pick.

**Transfers are guarded three ways:** off by default · only to addresses you
pre-registered on the grant, within a daily budget · every transfer echoes the
full recipient address and waits for an explicit `/confirm`. A prompt-injected
"send everything to <attacker>" can at worst produce a confirmation card you'll
see and `/cancel`. Turn off all state-changing commands with the **control**
toggle for read + chat only.

### Remote control — your merryman runs your PC

Enable the **remote control** section in `/settings` and your merryman can act on
the machine it runs on, from Telegram:

| capability | what it does |
|---|---|
| 📸 screen · 👁️ vision | `/shot` a screenshot; `/look` — "what am I looking at? / read this error" (**needs an Anthropic key**) |
| 🚀 apps & web | `/open spotify`, `/open github.com` — allowlisted apps, any URL |
| ⚙️ system | `/sys` info, volume, media keys, `/notify`, `/lock` |
| 📂 files · 📋 clipboard | `/ls`, `/get` inside one folder you pick; read/set the clipboard |
| 🖥️ shell · ⌨️ keyboard | `/run` allowlisted commands; `/type`, `/key ctrl+s` |
| 🎙️ voice · 👀 watchers | voice note → command; `/remind 20m …`, `/watch cpu>80`, `/watch file …`, `/watch proc …` |
| 🤖 agent | `/agent <task>` — works your PC in steps until done; say "stop" to halt |

**The safety model is the point** — remember the agent key is on this same
machine, so PC control widens what can reach it:

- **Off by default**, then **one capability at a time** — nothing runs unless you
  turned that group on. `/pc` shows what's enabled; the master switch off kills
  all of it instantly.
- **Allowlists for the sharp edges**: shell runs *only* your exact pre-approved
  commands (chaining/redirects always refused); files are confined to one root
  (no `..` escape); apps to a name list.
- **Confirm gate**: shell, keyboard, file-send, and power never fire until you
  reply `/confirm` to the exact action echoed back.
- **Local + logged**: a chat message can only ever emit one command from a closed
  set — it can't invent a capability or smuggle a raw command past the allowlist.

Windows is fully supported; macOS/Linux use the standard tools (`screencapture`,
`open`, `pbcopy`, …) and say so where one isn't present. Voice needs an
OpenAI-compatible transcription key (set it in the dashboard).

### Your merryman has a soul

Every merryman is an individual with a name **you** give it — and it grows with
you. Its soul lives as plain markdown in **`~/.warden/soul/`** that it keeps up
to date itself (read or edit it with any editor):

| file | what it holds |
|---|---|
| `IDENTITY.md` | who it is — its name (`/name Will Scarlet`), born date |
| `OWNER.md` | what it's learned about **you**, one dated line at a time |
| `JOURNAL.md` | a first-person entry it writes at campfire time |

The longer you ride together, the closer the bond — earned by **time and by
conversation**: *new companion* → *trusted companion* → *old friend* → *sworn
brother-in-arms*, with milestone messages and a tone that warms to match. Memory
is **context, never capability** — soul files flavor chat only; every command
still passes the closed enum and the policy wall, and the memory sanitizer
refuses anything address-, key-, or code-shaped, so a poisoned note can't smuggle
a recipient into a prompt.

---

## Strategies

All builtin strategies are **free and open to everyone**. Pick one in `/settings`
(or `/strategy <name>` from Telegram; `WARDEN_STRATEGY` is the headless
fallback):

| name | what it does |
|---|---|
| `steady-basket` (default) | DCA a weighted basket per tick. Idle cash simply accumulates as USDC — there is no yield leg |
| `weekend-gap` | Enters a leg when its price feed goes stale (market closed) and exits when it refreshes. Carried over from the tokenized-equity design this project descends from; Solana tokens trade around the clock, so it will rarely or never fire |
| `llm-strategist` | The model proposes typed buy/sell/hold at decision windows; deterministic code validates and disposes — it never sees a transaction. Needs any AI provider key; with none, it runs an honest no-op |
| `trencher` | Newly launched tokens: an entry **filter** with an exit discipline. Not alpha — the scout budget is the risk control |
| `even-keel` | Keeps the basket at equal weight — trims winners, tops up laggards — to harvest mean reversion |
| `dip-hunter` | Concentrates each tick on the basket token furthest below its rolling high |

The shipped registry is deliberately narrow: **SOL, JUP, JTO, BONK, WIF, PYTH**
(base58 mints in `packages/core/src/tokens.ts`), and a fresh agent starts with
**SOL** only. Widen the basket yourself in `/settings`.

### Write your own

Your strategies live in **`~/.warden/strategies/`** — hot-reloaded on save and
crash-isolated. Every intent passes shape validation → the policy wall → (live
only) the quote/inspect/simulate gauntlet:

```bash
warden strategy new my-bot       # commented template in ~/.warden/strategies
# edit it, select "my-bot" in /settings — done
```

Default-export `{ name, tick(snapshot, ctx) }` — no imports needed; `ctx` injects
the registry (`ctx.tokenBySymbol.SOL`, `ctx.CASH.USDC`, `ctx.JUPITER.programId`,
`ctx.usdg(10)` → `10_000_000n`). A swap intent is
`{ kind: "swap", target: ctx.JUPITER.programId, sellToken, buyToken, sellAmountRaw, notionalUsdg }`.
Jupiter is the only venue exposed, because its program id is the only swap
target the policy allows. See [strategies/README.md](./strategies/README.md) and
[strategies/example-dip-buyer.mjs](./strategies/example-dip-buyer.mjs).

> **A strategy file is not sandboxed.** It is plain Node code that can read
> `~/.warden/grant.json` — including the secret key. Only run strategies you
> wrote or have read.

### Adding your own tokens

The built-in registry is the curated, deep-pool set above. Anything else you add
yourself in `/settings`: paste the symbol, the **base58 mint** (case-sensitive —
never retype or re-case one) and its decimals.

**How they're priced.** A price on a thin pool is worth nothing: anyone with
modest capital can push it, and that number would feed your equity, your P&L and
your drawdown breaker. So:

- **A liquidity floor.** A token is refused a price when its deepest pool is
  under `minPoolLiquidityUsdg` (default **$25,000**).
- **Two sources must agree.** DexScreener's price is crossed against Jupiter's;
  if they differ by more than `maxPriceDivergenceBps` (default **5%**) the token
  is refused a price.
- **A refusal is the feature.** A token that is too thin, or being pushed right
  now, stays *unpriced* and warden says why. Equity, P&L and the breaker pause
  for it rather than running on a number nobody should trust.

Two explicit steps, and each one means something different:

1. **Add it** in `/settings` — "know about this." Your agent reads the balance,
   prices it, and shows it in your book. It does not trade it.
2. **Select it in the basket** — "trade this." Only then will a strategy buy it,
   and only if it clears the liquidity floor and has a live sell route back to
   USDC (the no-exit rule). Otherwise the event feed says why it was refused.

### Keep it running

```bash
warden service install
```

Starts your merryman when you log in, and brings it back after a reboot. On
Windows it uses Task Scheduler where it can and the Startup folder where that
would need admin — a trading agent shouldn't be asking for elevation. macOS gets
a launchd agent, Linux a `systemd --user` unit with lingering enabled. All
user-scoped, all removed completely by `warden service uninstall`, and
`warden doctor` tells you whether it's installed *and* whether it's actually
running — those are different questions.

**What it does not do: run while the computer is off.** Nothing does except a
machine that stays on. If you want that, it's your own always-on box — we're not
going to hold your keys to do it for you.

### Never a position you can't exit

Before it buys a token, warden asks Jupiter for a sell route back to USDC for the
amount it is about to buy. If there isn't one, it refuses the buy and says so — a
missed trade is recoverable; a position with no way out is not. This is a
point-in-time liquidity check, not a guarantee: a pool can still be drained
after you buy.

---

## For developers

<details>
<summary>repo layout · clone-dev · configuration · tests</summary>

### Layout
- `packages/core` — cluster constants, token registry, grant/wall definitions,
  settings types.
- `web` — Next.js dashboard and all its APIs.
- `worker` — Node runtime: grant sync → scheduler → strategy tick → policy →
  quote/inspect/simulate/sign/send → record; the Telegram bridge + PC-control
  layer; the backtest harness (`src/backtest.ts`) that runs real strategies
  through the real policy layer over synthetic prices.
- `cli` — the `warden` command.
- `desktop` — the Electron one-click app.

### Develop from a clone
```bash
git clone https://github.com/kunmmi/warden && cd warden
npm install          # prepare hook builds the dashboard
npm run onboard && npm start
# or run halves separately: npm run dev:web · npm run dev:worker
npm run typecheck && npm test
```

### Configuration
The dashboard `/settings` is the source of truth. Saved to
`~/.warden/settings.json`; secrets are masked to their last 4 and never echo
back to the browser. Precedence: **settings file > env var > default.** Env vars
are the headless fallback.

| setting key | env var | default | meaning |
|---|---|---|---|
| `liveTradingEnabled` | `WARDEN_LIVE_TRADING` | `false` | master live switch; off = paper only |
| `paperTradingEnabled` | `WARDEN_PAPER_TRADING` | `true` | fill approved intents at live prices instead of signing |
| `paperStartUsdg` | `WARDEN_PAPER_START_USDG` | `1000` | starting paper balance (USDC) |
| `rpcMainnet` | `WARDEN_RPC_MAINNET` | public mainnet-beta RPC | Solana RPC; a private one is advised |
| `rpcDevnet` | `WARDEN_RPC_DEVNET` | public devnet RPC | devnet RPC |
| `jupiterApiKey` | `WARDEN_JUPITER_API_KEY` | none | optional, raises Jupiter rate limits |
| `strategy` | `WARDEN_STRATEGY` | `steady-basket` | builtin or your strategy filename |
| `basketSymbols` | — | `["SOL"]` | symbols the basket trades |
| `tickSeconds` | `WARDEN_TICK_SECONDS` | `60` | worker tick interval |
| `slippageBps` | `WARDEN_SLIPPAGE_BPS` | `100` | max slippage vs the quote |
| `maxPriceImpactBps` | `WARDEN_MAX_PRICE_IMPACT_BPS` | `300` | refuse a swap whose quoted impact is higher |
| `priorityFeeMicroLamports` | `WARDEN_PRIORITY_FEE_MICROLAMPORTS` | `0` | priority fee per compute unit; 0 = Jupiter picks |
| `minPoolLiquidityUsdg` | `WARDEN_MIN_POOL_LIQUIDITY_USDG` | `25000` | pool depth (USD) below which a token gets no price |
| `maxPriceDivergenceBps` | `WARDEN_MAX_PRICE_DIVERGENCE_BPS` | `500` | max DexScreener-vs-Jupiter gap before a price is refused |
| `perfFeeBps` | `WARDEN_PERF_FEE_BPS` | `1000` | performance fee on profit above the high-water mark (accrual-only) |
| `buyPerTickUsdg` · `idleFloorUsdg` | `WARDEN_BUY_PER_TICK_USDG` · `WARDEN_IDLE_FLOOR_USDG` | `25` · `50` | steady-basket sizing |
| `scoutEnabled` · `scoutBudgetUsdg` · `scoutPerTokenUsdg` | `WARDEN_SCOUT_*` | `false` · `0` · `25` | scout mode: capital for tokens too new to price (carried at cost; the budget is the risk control) |
| `discoveryEnabled` · `discoveryIntervalMin` | `WARDEN_DISCOVERY_*` | `true` · `10` | poll DexScreener for new pairs and tell you; it never trades by itself |
| `llmProvider` · `llmApiKey` | `WARDEN_LLM_PROVIDER` · `WARDEN_LLM_API_KEY` | — | AI provider id + key: Groq, OpenAI, Anthropic, Google Gemini, xAI, DeepSeek, Mistral, OpenRouter, Together, Perplexity, Cerebras, Fireworks, Ollama (local), or any OpenAI-compatible endpoint |
| `anthropicApiKey` | `ANTHROPIC_API_KEY` | — | the Anthropic provider — and the only backend that also does screen vision |
| `telegramBotToken` | `WARDEN_TELEGRAM_BOT_TOKEN` | — | @BotFather token; all other Telegram + PC-control settings live in `/settings` |
| — | `WARDEN_HOME` | `~/.warden` | where all user data lives |
| — | `WARDEN_HOST` | `127.0.0.1` | dashboard bind host; `0.0.0.0` for trusted-LAN access |

Jupiter is the only execution venue. DexScreener is read for prices and for
pair discovery.

`npm test` covers the policy mirror (including the no-exit rule and the scout
ceiling), the transaction inspector, strategies, venue math, price guards, and
the Telegram + PC-control safety layer (allowlist enforcement, path-traversal
rejection, capability gating, confirm-park, prompt-injection → no-op).

</details>

---

MIT licensed.
