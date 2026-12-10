import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Docs",
  description: "Install Warden, create and fund a Solana hot wallet, run it, set up Telegram, enable PC control, and understand the safety model.",
};

const TOC = [
  ["Getting started", [["install", "Install"], ["wallet", "Create & fund a wallet"], ["paper-live", "Paper vs live"], ["run", "Run it"]]],
  ["Telegram", [["telegram", "Set up Telegram"], ["commands", "Commands"], ["transfers", "Transfers"], ["pc-control", "PC remote control"], ["voice", "Voice & vision"], ["soul", "The soul"]]],
  ["Trading", [["strategies", "Strategies"], ["tokens", "Tokens"], ["execution", "Jupiter & prices"], ["custom", "Write your own bot"]]],
  ["Reference", [["safety", "Safety model"], ["config", "Configuration"], ["troubleshooting", "Troubleshooting"], ["faq", "FAQ"]]],
] as const;

const GITHUB = "https://github.com/kunmmi/warden";

export default function Docs() {
  return (
    <div className="wrap doc-shell">
      <aside className="doc-side">
        <nav className="doc-toc">
          {TOC.map(([group, items]) => (
            <div key={group}>
              <h6>{group}</h6>
              {items.map(([id, label]) => (
                <a key={id} href={`#${id}`}>
                  {label}
                </a>
              ))}
            </div>
          ))}
        </nav>
      </aside>

      <article className="doc-body">
        <h1>Documentation</h1>
        <p className="doc-lead">
          Warden is a self-hosted band of autonomous trading agents for Solana. Everything
          runs on your machine; your key never leaves it. This guide takes you from install to a
          named agent you chat with on Telegram.
        </p>

        {/* ── install ── */}
        <h2 id="install">Install</h2>
        <p>
          Runs on <strong>Linux, macOS, and Windows</strong> — one Node package, no Docker, no clone.
          Requires <strong>Node 22.12+</strong> (for the built-in SQLite); no Node yet? The one-line
          installer sets it up and puts warden on your PATH.
        </p>
        <pre className="code">
{`# Linux / macOS
curl -fsSL https://raw.githubusercontent.com/kunmmi/warden/main/install.sh | bash

# Windows (PowerShell)
irm https://raw.githubusercontent.com/kunmmi/warden/main/install.ps1 | iex`}
        </pre>
        <p>Already have Node 22.12+? This works on any OS:</p>
        <pre className="code">
{`npm install -g github:kunmmi/warden
warden setup      # checks node / npm / PATH, prints exact fixes
warden start      # dashboard at localhost:3100 + the worker
warden update     # upgrade later (stops the band, installs, restarts)`}
        </pre>
        <div className="callout danger">
          <strong>Install from GitHub, not from the npm registry.</strong> Warden has{" "}
          <strong>no published npm package</strong>. The name <code className="inline">warden</code> on
          npm belongs to an unrelated project, and <code className="inline">merrymen</code> is the
          upstream project this was forked from — installing either gets you someone else&apos;s
          software, not this one. Always use{" "}
          <code className="inline">npm install -g github:kunmmi/warden</code> or the one-line
          installers above.
        </div>
        <p>
          On a headless Linux box the dashboard won&apos;t auto-open — it prints{" "}
          <code className="inline">localhost:3100</code>; set{" "}
          <code className="inline">WARDEN_HOST=0.0.0.0</code> to reach it across a trusted LAN.
          Verify a fresh box with <code className="inline">warden doctor</code> — it checks Node,
          SQLite, Solana RPC reach, keys, and paper/live mode, no wallet needed.
        </p>
        <div className="callout">
          <strong>“warden: command not found”?</strong> npm&apos;s global-bin folder isn&apos;t on your PATH.
          Run <code className="inline">warden setup</code> for the exact one-time fix for your OS, or
          re-run the one-line installer, which puts it on PATH for you.
        </div>
        <p>
          All your data lives in <code className="inline">~/.warden</code> (settings, grant, ledger, your
          strategies, your agent&apos;s soul). The install is disposable — upgrades never touch your data.
          The dashboard binds to <strong>localhost only</strong>; to reach it from your phone on a
          trusted network, start with <code className="inline">WARDEN_HOST=0.0.0.0 warden start</code>.
        </p>

        {/* ── wallet ── */}
        <h2 id="wallet">Create &amp; fund a wallet</h2>
        <p>
          Open <code className="inline">localhost:3100/grant</code>. There is nothing to connect — Warden
          generates a fresh <strong>capped hot wallet</strong>: one local ed25519 keypair, stored on your
          machine. There is no smart account, no bundler and no separate owner key. You set the caps,
          then fund the wallet&apos;s address. Pick your ground:
        </p>
        <table>
          <thead>
            <tr><th>cluster</th><th>what it is</th></tr>
          </thead>
          <tbody>
            <tr>
              <td><strong>mainnet-beta</strong></td>
              <td>Real SOL, real USDC, real execution through Jupiter. This is the default and the only place the token registry and Jupiter routes are meaningful — start small.</td>
            </tr>
            <tr>
              <td><strong>devnet</strong></td>
              <td>A sandbox for exercising the plumbing with free devnet SOL. The mainnet token mints don&apos;t exist there and Jupiter doesn&apos;t route it, so don&apos;t expect real swaps — use paper mode against live mainnet prices instead.</td>
            </tr>
          </tbody>
        </table>
        <p>
          To fund it, send from your own wallet or an exchange: <strong>USDC</strong> (SPL, 6 decimals) as
          the cash leg, plus a little <strong>SOL</strong> for transaction fees and rent. Warden keeps a
          small SOL reserve back (0.01 SOL) so the wallet can always pay to exit a position; SOL is never
          traded below it. Addresses are base58 and <strong>case-sensitive</strong> — copy them exactly.
        </p>
        <div className="callout danger">
          <strong>Back up the wallet key.</strong> The secret key in <code className="inline">~/.warden</code> is
          the wallet. Lose it and the funds are gone — there is no recovery service. Anyone who copies
          that file can spend the balance, so treat the machine accordingly.
        </div>
        <h3>Caps — and what they are</h3>
        <p>
          The caps you set — per-trade, daily, ops/day, drawdown breaker, grant expiry — are enforced{" "}
          <strong>by Warden&apos;s own policy code</strong> before anything is signed. They are{" "}
          <strong>not enforced on-chain</strong>: Solana has no equivalent of a spending-limit contract for a
          plain keypair. They stop bugs, a runaway strategy, or a bad model output. They do not stop an
          attacker who has taken over the machine and the process holding the key.
        </p>
        <div className="callout warn">
          <strong>The amount you fund is the maximum you can lose.</strong> That is the one limit nothing
          can talk its way around. Send the agent what you are prepared to lose and keep the rest in a
          wallet Warden has never seen.
        </div>
        <p>
          Withdrawals are closed by default: the agent can only send USDC to addresses you pre-registered
          when you created the wallet. Moving funds anywhere else is always possible for you directly —
          export the key, or run <code className="inline">warden recover</code>.
        </p>

        {/* ── paper vs live ── */}
        <h2 id="paper-live">Paper vs live</h2>
        <p>
          Warden starts in <strong>paper mode</strong>: real Solana market prices, the full policy wall and
          route/quote checks, but simulated fills against a pretend book. No funds required, nothing
          signed. <strong>Live trading is an explicit opt-in</strong> — a switch in settings
          (<code className="inline">liveTradingEnabled</code>, or <code className="inline">WARDEN_LIVE_TRADING=1</code> for
          headless boxes). Until it is on, the agent cannot sign a swap even if the wallet is funded.
        </p>
        <div className="callout">
          <strong>Going live:</strong> fund the wallet (USDC + a little SOL), optionally point Warden at a
          private RPC (<code className="inline">rpcMainnet</code> / <code className="inline">WARDEN_RPC_MAINNET</code> — the
          public endpoint is rate-limited and a Helius/Triton-style URL is advised for one-minute ticks),
          then flip the live-trading switch. Same agent, same caps.
        </div>

        {/* ── run ── */}
        <h2 id="run">Run it</h2>
        <pre className="code">
{`warden start      # dashboard (localhost:3100) + the 24/7 worker
warden doctor     # node / keys / RPC / grant / db checks
warden status     # heartbeat, grant, trades, equity
warden selftest   # one policy-legal no-op through the full pipeline
warden kill       # kill switch — destroys the grant
warden recover    # sweep the wallet's funds to an address you control`}
        </pre>
        <p>
          Each tick the worker runs: <strong>grant sync → market safety → strategy proposes → policy
          check → Jupiter quote → inspect &amp; simulate → sign → record</strong>. It re-reads your settings every tick,
          so dashboard changes apply within one tick — no restart.
        </p>

        {/* ── telegram ── */}
        <h2 id="telegram">Set up Telegram</h2>
        <ol>
          <li>Message <strong>@BotFather</strong> → <code className="inline">/newbot</code> → copy the token.</li>
          <li>Dashboard → <strong>Settings → Telegram</strong> → paste the token, hit <strong>test connection</strong> (it shows your <code className="inline">@botname</code>), enable.</li>
          <li>Message your bot <code className="inline">/link &lt;code&gt;</code> — the one-time code is shown in settings. You become the owner; only allowlisted chats are obeyed.</li>
        </ol>
        <p>
          There&apos;s a <strong>Chat on Telegram</strong> button on the dashboard too. Commands work
          bare; with an LLM key set (any supported provider), plain English works — “how are we doing?”,
          “pause everything”, “why did you buy that?”.
        </p>

        {/* ── commands ── */}
        <h2 id="commands">Commands</h2>
        <table>
          <tbody>
            <tr><td><code className="inline">/status /positions /pnl /trades</code></td><td>read the live book</td></tr>
            <tr><td><code className="inline">/report · /brag · /why</code></td><td>daily report · shareable scorecard · explain the last trade</td></tr>
            <tr><td><code className="inline">/buy &lt;SYM&gt; &lt;usdc&gt; · /sell …</code></td><td>trade (passes the policy wall)</td></tr>
            <tr><td><code className="inline">/transfer &lt;address&gt; &lt;usdc&gt;</code></td><td>send USDC out (registered addresses only) — always asks to /confirm</td></tr>
            <tr><td><code className="inline">/alert &lt;SYM&gt; &gt; &lt;price&gt;</code></td><td>one-shot price alerts · /alerts · /unalert</td></tr>
            <tr><td><code className="inline">/pause /resume · /strategy · /cap</code></td><td>steer the worker (cap only tightens)</td></tr>
            <tr><td><code className="inline">/name · /soul · /remember</code></td><td>name it, see who it is, teach it about you</td></tr>
            <tr><td><code className="inline">/kill</code></td><td>destroy the grant, stand the band down</td></tr>
          </tbody>
        </table>
        <p>
          <strong>It speaks first too</strong> (toggle in settings): a ping the moment a trade lands
          or the wall turns one back, warnings for grant expiry / drawdown / low SOL, your price
          alerts, and a daily campfire report at the hour you pick.
        </p>

        {/* ── transfers ── */}
        <h2 id="transfers">Transfers</h2>
        <p>Sending USDC out of the wallet is triple-guarded:</p>
        <ul>
          <li><strong>Off by default</strong> — enable “allow transfers” in settings.</li>
          <li><strong>Registered addresses only, amount-capped by policy</strong> — the recipient must be on the withdrawal list you set when creating the wallet (empty by default = no transfers at all), and the per-transfer amount is capped by Warden&apos;s policy.</li>
          <li><strong>Always confirmed</strong> — every transfer echoes the full recipient address and waits for an explicit <code className="inline">/confirm</code> (90s), plus a daily transfer budget.</li>
        </ul>
        <p>
          A prompt-injected “send everything to an address I never registered” is refused outright, and at worst produce a confirmation card you
          will see and <code className="inline">/cancel</code>. Transfers need a wallet created with at least one
          withdrawal address; a wallet without one gets a “re-create your wallet” reply instead.
        </p>

        {/* ── pc control ── */}
        <h2 id="pc-control">PC remote control</h2>
        <p>
          Enable the <strong>remote control</strong> section in settings and your agent can act on
          the machine it runs on, from Telegram. It is a hot wallet for your desktop, so the whole
          design is safety-first:
        </p>
        <table>
          <tbody>
            <tr><td>📸 screen · 👁️ vision</td><td><code className="inline">/shot</code>; “what am I looking at? / read this error”</td></tr>
            <tr><td>🚀 apps &amp; web</td><td><code className="inline">/open spotify</code>, <code className="inline">/open github.com</code></td></tr>
            <tr><td>⚙️ system</td><td><code className="inline">/sys</code>, volume, media, <code className="inline">/notify</code>, <code className="inline">/lock</code>, sleep/shutdown</td></tr>
            <tr><td>📂 files · 📋 clipboard</td><td><code className="inline">/ls</code>, <code className="inline">/get</code> inside one folder you pick; clipboard</td></tr>
            <tr><td>🖥️ shell · ⌨️ keyboard</td><td><code className="inline">/run</code> allowlisted commands; <code className="inline">/type</code>, <code className="inline">/key ctrl+s</code></td></tr>
            <tr><td>👀 watchers</td><td><code className="inline">/remind 20m …</code>, <code className="inline">/watch cpu&gt;80</code>, watch a file or process</td></tr>
          </tbody>
        </table>
        <ul>
          <li><strong>Off by default</strong>, then one capability at a time. <code className="inline">/pc</code> shows what&apos;s on; the master switch off kills all of it.</li>
          <li><strong>Allowlists for the sharp edges</strong>: shell runs only your exact pre-approved commands (chaining/redirects refused); files are confined to one root (no <code className="inline">..</code> escape); apps to a name list.</li>
          <li><strong>Confirm gate</strong>: shell, keyboard, file-send, and power never fire until you <code className="inline">/confirm</code> the exact action echoed back.</li>
        </ul>
        <div className="callout">Windows is fully supported; macOS/Linux use the standard tools and say so where one isn&apos;t present.</div>

        {/* ── voice ── */}
        <h2 id="voice">Voice &amp; vision</h2>
        <p>
          Send a Telegram <strong>voice note</strong> and it&apos;s transcribed and run as a command
          (needs an OpenAI-compatible transcription key, set in the dashboard). <strong>Vision</strong>{" "}
          (“what am I looking at?”) screenshots your screen and answers with Claude — this one
          specifically needs your own Anthropic key, unlike chat and the strategist, which run on any
          provider you configure.
        </p>

        {/* ── soul ── */}
        <h2 id="soul">The soul</h2>
        <p>
          Every agent is an individual. Its soul lives as plain markdown in{" "}
          <code className="inline">~/.warden/soul/</code>:
        </p>
        <table>
          <tbody>
            <tr><td><code className="inline">IDENTITY.md</code></td><td>who it is — its name (<code className="inline">/name Will Scarlet</code>), born date</td></tr>
            <tr><td><code className="inline">OWNER.md</code></td><td>what it&apos;s learned about you, one dated line at a time</td></tr>
            <tr><td><code className="inline">JOURNAL.md</code></td><td>a first-person entry it writes at campfire time</td></tr>
          </tbody>
        </table>
        <p>
          The bond deepens over time — new companion → trusted companion (a week) → old friend (a
          month) → sworn brother-in-arms (100 days), with milestone messages and a tone that warms to
          match. Memory is <strong>context, never capability</strong>: soul files flavor chat only,
          and the sanitizer refuses anything address-, key-, or code-shaped.
        </p>

        {/* ── strategies ── */}
        <h2 id="strategies">Strategies</h2>
        <p>
          All six are builtin and free. Pick one in settings (or{" "}
          <code className="inline">/strategy &lt;name&gt;</code> from Telegram). The shipped basket starts as{" "}
          <strong>SOL</strong>, with USDC as the cash leg; you choose which registry tokens to add. Trades route through{" "}
          Jupiter.
        </p>
        <table>
          <tbody>
            <tr><td><code className="inline">steady-basket</code></td><td>DCA a weighted slice of the basket every tick (default). Idle cash simply stays as cash.</td></tr>
            <tr><td><code className="inline">weekend-gap</code></td><td>Deterministic state machine: enter a leg when its price feed goes stale, exit when it refreshes. The shipped Solana basket carries no stale-price feeds, so it idles unless you wire one.</td></tr>
            <tr><td><code className="inline">llm-strategist</code></td><td>The model proposes typed buy/sell/hold; deterministic code disposes. Needs an LLM key — any supported provider.</td></tr>
            <tr><td><code className="inline">trencher</code></td><td>Newly listed tokens surfaced by DexScreener discovery — and only ever tokens you have added yourself. A risk filter with an exit discipline: every entry condition must hold, any one breaking exits. Memecoins can go to zero; size accordingly.</td></tr>
            <tr><td><code className="inline">even-keel</code></td><td>Keeps the basket at equal weight: trims what ran ahead, tops up what lagged, by a bounded amount each tick.</td></tr>
            <tr><td><code className="inline">dip-hunter</code></td><td>Concentrates the tick&apos;s budget on the one basket token furthest below its rolling high. Buys only.</td></tr>
          </tbody>
        </table>
        <div className="callout">
          <strong>Bring your own model.</strong> The strategist and Telegram chat run on Groq, OpenAI,
          Anthropic, Google Gemini, xAI, DeepSeek, Mistral, OpenRouter, Together, Perplexity, Cerebras,
          Fireworks, a local Ollama, or any OpenAI-compatible endpoint. Your key, your bill, stored on
          your machine.
        </div>

        {/* ── tokens ── */}
        <h2 id="tokens">Tokens</h2>
        <p>
          The curated registry is small on purpose — liquid SPL tokens checked against live pair data:
          <strong> SOL, JUP, JTO, BONK, WIF and PYTH</strong>, with <strong>USDC</strong> as cash. Decimals
          are read per mint (SOL 9, USDC 6, BONK 5 — never assumed). You can add your own mint in settings;
          it is your choice and your risk, and it has to clear the same liquidity guards before it is valued
          or traded. Mint addresses are base58 and case-sensitive.
        </p>

        {/* ── execution ── */}
        <h2 id="execution">Jupiter, price guards &amp; transaction inspection</h2>
        <p>
          Every swap goes <strong>quote → inspect → simulate → sign → send</strong>:
        </p>
        <ul>
          <li><strong>Quote</strong> from Jupiter, with a minimum-out and a slippage ceiling taken from your settings.</li>
          <li><strong>Inspect the transaction</strong> Jupiter returns before signing it: which programs it calls, which accounts it touches, who pays the fee. Anything that does not look like the swap you asked for is refused.</li>
          <li><strong>Simulate</strong> it against the cluster; a failed or surprising simulation means nothing is signed.</li>
          <li><strong>Sign &amp; send</strong> with the local keypair, only when live trading is switched on.</li>
        </ul>
        <p>
          <strong>Price guards.</strong> Prices come from DexScreener and are cross-checked against Jupiter.
          A token whose two sources disagree by more than your tolerance, whose liquidity is below your
          floor, or whose market data is stale is not valued and not traded. Sells always run the exit
          check too — a token you can buy but not sell is flagged, not held quietly.
        </p>

        {/* ── custom ── */}
        
        <h2 id="custom">Write your own bot</h2>
        <p>Your strategies live in <code className="inline">~/.warden/strategies/</code> — hot-reloaded, crash-isolated, and unable to exceed the caps you set.</p>
        <pre className="code">
{`warden strategy new my-bot    # commented template
warden strategy list          # builtins + yours
# edit it, select "my-bot" in settings — done`}
        </pre>
        <p>
          Default-export <code className="inline">{`{ name, tick(snapshot, ctx) }`}</code>. <code className="inline">ctx</code> injects the
          verified registry (<code className="inline">ctx.tokenBySymbol.SOL</code>, <code className="inline">ctx.usdg(10)</code> — ten dollars of USDC). Every
          intent still passes shape validation → the policy wall → Jupiter quote → transaction inspection
          → simulation before it is signed.
        </p>

        {/* ── safety ── */}
        <h2 id="safety">Safety model</h2>
        <p>
          One rule: <strong>the model proposes, deterministic code disposes.</strong> No strategist,
          Telegram message, or voice note ever builds a transaction, moves funds, or touches your PC
          without passing a closed, typed command set and — for money — the policy wall.
        </p>
        <ul>
          <li><strong>Trades</strong> pass caps checked by Warden&apos;s policy code (not on-chain); every swap is quoted, inspected and simulated before it is signed.</li>
          <li><strong>Transfers</strong> go only to addresses you pre-registered, are amount-capped by policy, off by default, and confirm-gated.</li>
          <li><strong>PC actions</strong> are off by default, per-capability, allowlisted, and the sharp ones are confirmed.</li>
          <li><strong>Secrets</strong> live only in <code className="inline">~/.warden</code> and are masked before they ever reach the browser.</li>
          <li><strong>The kill switch</strong> destroys the grant; grant expiry is the backstop. The funded balance is the hard limit on loss.</li>
        </ul>
        <div className="callout warn">
          The wallet key is stored in plain text locally today (production TEE custody is on the roadmap).
          Treat the wallet like a hot wallet — small amounts, back up the key.
        </div>
        <h3>Why not a platform&apos;s own agent?</h3>
        <p>
          A first-party agent is custodial by construction — their servers, their keys, their
          discretion; the safety story is a terms-of-service. Warden inverts the trust: the agent
          runs on <em>your</em> machine and holds a separate, capped hot wallet whose key never leaves
          it. To be honest about the trade-off: on Solana the caps are enforced by Warden&apos;s own
          code, not by the chain, so a fully compromised machine could spend everything in that wallet.
          What bounds the damage is the balance you chose to fund — never your main holdings. And you
          can check, not believe: the dashboard links the wallet to Solscan, and its{" "}
          <strong>prove the wall</strong> button fires malicious intents — an oversized trade, a
          transfer to an unregistered address, an expired grant — through the live policy so you can
          watch each one bounce.
        </p>

        {/* ── config ── */}
        <h2 id="config">Configuration</h2>
        <p>
          The dashboard <strong>Settings</strong> is the source of truth — Essentials up front, everything
          else under Advanced. Saved to <code className="inline">~/.warden/settings.json</code>; secrets are masked
          and never echo back. Precedence: <strong>settings file → env var → default</strong>. Env vars
          are the headless fallback (<code className="inline">WARDEN_RPC_MAINNET</code>, <code className="inline">WARDEN_LIVE_TRADING</code>, <code className="inline">WARDEN_LLM_API_KEY</code>,{" "}
          <code className="inline">WARDEN_TELEGRAM_BOT_TOKEN</code>, <code className="inline">WARDEN_HOST</code>, …). See the{" "}
          <a className="link" href={`${GITHUB}#readme`} target="_blank" rel="noreferrer">README</a> for the full table.
        </p>

        {/* ── troubleshooting ── */}
        <h2 id="troubleshooting">Troubleshooting</h2>
        <h3>Windows: “running scripts is disabled on this system”</h3>
        <p>
          Windows PowerShell ships locked to <code className="inline">Restricted</code>, which blocks npm&apos;s
          and Warden&apos;s <code className="inline">.ps1</code> command shims (you&apos;ll see{" "}
          <code className="inline">PSSecurityException</code>). The installer fixes this for you now; if you
          installed earlier, run this once — no admin needed, current user only:
        </p>
        <pre className="code">{`Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`}</pre>
        <p>
          Then <code className="inline">warden setup</code> works. Or skip the policy entirely and call it
          as <code className="inline">warden.cmd setup</code> (or run from cmd.exe / Git Bash).
        </p>
        <h3>The dashboard won&apos;t open</h3>
        <p>Run <code className="inline">warden doctor</code>. The prebuilt dashboard ships with the package, so a missing build usually means an interrupted install — reinstall with <code className="inline">npm i -g github:kunmmi/warden</code>.</p>
        <h3>Trades never land</h3>
        <p>Live trading needs three things together: the wallet on <strong>mainnet-beta</strong>, the <strong>live-trading switch</strong> on in settings, and the wallet funded with <strong>USDC for capital and a little SOL for fees</strong>. With live trading off the agent stays in paper mode — it simulates but never signs. If trades are refused, check the dashboard&apos;s rejection reasons: the usual causes are a price-source disagreement, thin liquidity, a failed simulation, or the SOL fee reserve. A rate-limited public RPC can also drop sends — try a private RPC URL. Devnet cannot produce real fills: the mainnet mints and Jupiter routes don&apos;t exist there.</p>
        <h3>Telegram says “not authorized”</h3>
        <p>Only allowlisted chats are obeyed. Send <code className="inline">/link &lt;code&gt;</code> with the code from settings to claim ownership.</p>
        <h3>A PC command is refused</h3>
        <p>Enable <strong>remote control</strong> and the specific capability in settings. Shell/apps also need the exact command/app on their allowlist; <code className="inline">/pc</code> shows what&apos;s on.</p>
        <h3>Still stuck?</h3>
        <p>Open an issue on <a className="link" href={`${GITHUB}/issues`} target="_blank" rel="noreferrer">GitHub</a> — include your OS and what <code className="inline">warden doctor</code> prints.</p>
        <p>
          <code className="inline">warden doctor</code> is safe to share: it reports <em>whether</em> a key is
          set, never the key itself (it does print install paths, which include your username). Your{" "}
          <strong>bot token, private key and grant link</strong> are a different matter — nobody helping you
          needs them, and a GitHub issue is public forever. If you screenshot the settings page,
          check what&apos;s in the fields first.
        </p>

        {/* ── faq ── */}
        <h2 id="faq">FAQ</h2>
        <h3>My grant expired — do I pay to renew it? Do I have to redeploy?</h3>
        <p>
          <strong>No and no.</strong> The expiry is a safety timer, not a subscription. A grant is a
          local record of your caps and its expiry — nothing goes on-chain to create or renew one, so
          renewing costs <strong>no fees</strong>, and your wallet, funds, and history
          stay exactly where they are. When the grant is close to expiring (or already expired), the{" "}
          <code className="inline">/grant</code> page shows a <strong>“renew the grant (free)”</strong>{" "}
          button — one click extends the same wallet under the same caps. Your
          agent also pings you on Telegram before it expires.
        </p>
        <h3>Does the expiry apply in paper mode too?</h3>
        <p>
          Yes — expiry applies in <strong>every</strong> mode, paper and live. It&apos;s the guarantee
          that a forgotten agent can&apos;t run forever. It is enforced by the worker, which stops the
          agent once the grant lapses (not by the chain — see the safety model). Renewal is the same
          free one-click either way.
        </p>
        <h3>This feels built for devs — is easier onboarding coming? A desktop app?</h3>
        <p>
          Heard, and yes. Today the easiest path is the <a className="link" href="#install">one-line
          installer</a> — it checks Node, installs Warden, and <code className="inline">warden
          start</code> opens the dashboard in your browser; you never need to write code (strategies
          are optional, presets cover the rest). The <strong>1-click Windows desktop app</strong> (.exe
          — no terminal at all) also ships now, on the{" "}
          <a className="link" href={`${GITHUB}/releases`} target="_blank" rel="noreferrer">releases page</a>.
          Either way it&apos;s the same stack on your machine, never a hosted service — your keys
          stay with you.
          <br />
          <br />
          To keep it running across logouts and reboots, <code className="inline">warden service
          install</code> (or the tray toggle in the desktop app). Said plainly:{" "}
          <strong>that survives logout, sleep and reboot — it can&apos;t run while the computer is
          off.</strong> Nothing does except a machine that stays on, and the honest version of that
          is your own always-on box, not us holding your keys.
        </p>

        <div className="callout" style={{ marginTop: 40 }}>
          Still stuck? Open an issue on <a className="link" href={`${GITHUB}/issues`} target="_blank" rel="noreferrer">GitHub</a>.
        </div>
      </article>
    </div>
  );
}
