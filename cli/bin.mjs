#!/usr/bin/env node
/**
 * warden CLI — the terminal front door.
 *
 * Install (no clone):   npm install -g warden        (or github:millw14/warden)
 * Then:                 warden onboard && warden start
 *
 *   warden onboard        interactive setup wizard (RPC, strategy, basket)
 *   warden start          run web + worker together
 *   warden doctor         diagnose the whole stack
 *   warden status         what the agent is doing right now
 *   warden strategy new   scaffold a custom strategy in ~/.warden/strategies
 *   warden strategy list  builtins + your strategies
 *   warden selftest       one policy-legal no-op through the full pipeline
 *   warden kill           terminal kill switch (archives + deletes the grant)
 *   warden wallets        every wallet on this machine (live + archived) + balances
 *   warden recover        export the agent key, or sweep its funds to a wallet you control
 *
 * Zero dependencies. All user data lives in ~/.warden (override with
 * WARDEN_HOME) — the install location stays disposable.
 */

import { spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { banner, c, spinner, type as typeOut, withSpinner } from "./ui.mjs";

// Where the PACKAGE lives (npm global dir or a checkout) — code, never data.
import { installService, serviceLogTail, serviceStatus, uninstallService } from "./service.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Where the USER's data lives — settings, grant, ledger, strategies.
const HOME = process.env.WARDEN_HOME ?? path.join(os.homedir(), ".warden");
const SETTINGS = path.join(HOME, "settings.json");
const GRANT = path.join(HOME, "grant.json");
const HEARTBEAT = path.join(HOME, "heartbeat.json");
const DB = path.join(HOME, "warden.db");
const STRATEGIES = path.join(HOME, "strategies");
// Every wallet this machine has armed — one file per hot wallet. grant.json is
// a single slot, so replacing or killing a wallet archives the old one here first
// (with its secret key) instead of stranding whatever's still funded in it.
const GRANTS_ARCHIVE = path.join(HOME, "grants");
const PKG_STRATEGIES = path.join(ROOT, "strategies");
const WELCOMED = path.join(HOME, ".welcomed");

const RPC_MAINNET = "https://api.mainnet-beta.solana.com";
const RPC_DEVNET = "https://api.devnet.solana.com";
const SOLANA_MAINNET = 101; // warden's own cluster labels (core/chain.ts)
const SOLANA_DEVNET = 103;
// Circle USDC: the one cash token. 6 decimals, same unit the whole worker counts in.
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDC_MINT_DEVNET = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const WSOL_MINT = "So11111111111111111111111111111111111111112";
const JUP_QUOTE_URL = `https://lite-api.jup.ag/swap/v1/quote?inputMint=${WSOL_MINT}&outputMint=${USDC_MINT}&amount=100000000&slippageBps=50`;
const DEXSCREENER_URL = `https://api.dexscreener.com/latest/dex/tokens/${WSOL_MINT}`;
const BASE58_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/; // base58 — case-sensitive, never fold case
const BUILTINS = ["steady-basket", "weekend-gap", "llm-strategist", "even-keel", "dip-hunter"];
// tsx worker entry behind `warden recover export|sweep`.
const RECOVER_CLI = path.join(ROOT, "worker", "src", "recover-cli.ts");
const SOLSCAN = "https://solscan.io";
const clusterSuffix = (chainId) => (chainId === SOLANA_DEVNET ? "?cluster=devnet" : "");
const solscanAccount = (chainId, addr) => `${SOLSCAN}/account/${addr}${clusterSuffix(chainId)}`;

const green = c.green;
const red = c.red;
const yellow = c.gold;
const dim = c.dim;
const bold = c.bold;
const ok = (s) => console.log(`  ${green("✓")} ${s}`);
const bad = (s) => console.log(`  ${red("✗")} ${s}`);
const warn = (s) => console.log(`  ${yellow("⚑")} ${s}`);

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8").replace(/^﻿/, ""));
  } catch {
    return null;
  }
}

/** Create ~/.warden, migrate any legacy <checkout>/.data, seed the example. */
function ensureHome() {
  mkdirSync(STRATEGIES, { recursive: true });
  const legacy = path.join(ROOT, ".data");
  if (existsSync(legacy)) {
    for (const name of ["settings.json", "grant.json", "warden.db", "heartbeat.json"]) {
      const from = path.join(legacy, name);
      const to = path.join(HOME, name);
      if (existsSync(from) && !existsSync(to)) {
        try {
          copyFileSync(from, to);
          console.log(dim(`  migrated legacy .data/${name} → ${to}`));
        } catch {
          /* best effort */
        }
      }
    }
  }
  // Seed the example strategy + doc so the folder explains itself.
  for (const name of ["example-dip-buyer.mjs", "README.md"]) {
    const from = path.join(PKG_STRATEGIES, name);
    const to = path.join(STRATEGIES, name);
    if (existsSync(from) && !existsSync(to)) {
      try {
        copyFileSync(from, to);
      } catch {
        /* best effort */
      }
    }
  }
}

/** Write a file that holds secrets with owner-only (0600) perms. Best-effort on non-POSIX. */
function writeSecret(file, data) {
  writeFileSync(file, data, { encoding: "utf8", mode: 0o600 });
  try {
    chmodSync(file, 0o600);
  } catch {
    /* Windows / already tight */
  }
}

function writeSettings(next) {
  ensureHome();
  writeSecret(SETTINGS, JSON.stringify(next, null, 2)); // holds plaintext API keys
}

/** Symbols straight from the registry source — stays in sync with core. */
function knownSymbols() {
  try {
    const src = readFileSync(path.join(ROOT, "packages", "core", "src", "tokens.ts"), "utf8");
    return [...src.matchAll(/symbol: "([A-Z]+)"/g)].map((m) => m[1]);
  } catch {
    return ["AAPL", "MSFT", "QQQ"];
  }
}

async function listCustom() {
  try {
    const files = await readdir(STRATEGIES);
    return files
      .filter((f) => /\.(ts|mts|mjs|js)$/.test(f) && !f.startsWith("."))
      .map((f) => f.replace(/\.(ts|mts|mjs|js)$/, ""))
      .filter((n) => /^[A-Za-z0-9_-]{1,64}$/.test(n))
      .sort();
  } catch {
    return [];
  }
}

/**
 * Spawn a local tool robustly across platforms. On Windows the .bin shims are
 * .cmd files, which Node 22 only runs via shell:true — and shell:true needs the
 * exe path AND any space-containing args quoted (the package or repo path may
 * contain spaces, e.g. "milla projects"). On POSIX we spawn directly, no shell.
 */
function toolSpawn(bin, args, opts, sync = false) {
  const runner = sync ? spawnSync : spawn;
  if (process.platform === "win32") {
    const q = (s) => (/[\s&()[\]{}^=;!'+,`~]/.test(s) ? `"${s}"` : s);
    const line = `${q(bin)} ${args.map(q).join(" ")}`;
    return runner(line, { ...opts, shell: true, windowsHide: true });
  }
  return runner(bin, args, { ...opts, shell: false });
}

/** Local binary from the package's own node_modules (works installed or cloned). */
function localBin(name) {
  const bin = path.join(ROOT, "node_modules", ".bin", process.platform === "win32" ? `${name}.cmd` : name);
  if (!existsSync(bin)) {
    bad(`${name} not found in ${dim(path.join(ROOT, "node_modules", ".bin"))} — is the install complete? (npm install)`);
    process.exit(1);
  }
  return bin;
}

function makePrompter() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  const ask = (q) => new Promise((res) => rl.question(q, res));
  const askSecret = (q) =>
    new Promise((res) => {
      const orig = rl._writeToOutput.bind(rl);
      process.stdout.write(q);
      rl._writeToOutput = (s) => {
        if (s.includes("\n") || s.includes("\r")) orig(s);
        else rl.output.write("*");
      };
      rl.question("", (answer) => {
        rl._writeToOutput = orig;
        res(answer);
      });
    });
  return { rl, ask, askSecret, close: () => rl.close() };
}

async function rpcCall(url, method, params = []) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: controller.signal,
    });
    const json = await res.json();
    return json.result ?? null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// ───────────────────────────────────────────────────────── wallets/archive ──

/** Copy the live grant into the archive before anything destroys it. */
function archiveCurrentGrant() {
  try {
    const raw = readFileSync(GRANT, "utf8");
    const g = JSON.parse(raw.replace(/^﻿/, ""));
    if (!g?.wallet || !g?.secretKey) return null;
    mkdirSync(GRANTS_ARCHIVE, { recursive: true, mode: 0o700 });
    // Archived grant holds the plaintext agent SECRET KEY — owner-only perms (0600).
    // Base58 is case-sensitive, so the address is used verbatim as the filename.
    writeSecret(path.join(GRANTS_ARCHIVE, `${g.wallet}.json`), raw);
    return g.wallet;
  } catch {
    return null; // nothing to keep
  }
}

/** Archived wallets that still carry their secret key (i.e. recoverable). */
async function archivedWallets() {
  try {
    const files = await readdir(GRANTS_ARCHIVE);
    return files
      .filter((f) => f.endsWith(".json"))
      .map((f) => readJson(path.join(GRANTS_ARCHIVE, f)))
      .filter((g) => g && g.wallet);
  } catch {
    return [];
  }
}

const rpcFor = (s, chainId) =>
  chainId === SOLANA_DEVNET
    ? (s.rpcDevnet || process.env.WARDEN_RPC_DEVNET || RPC_DEVNET)
    : (s.rpcMainnet || process.env.WARDEN_RPC_MAINNET || RPC_MAINNET);

/** Native SOL balance, in SOL. null if the RPC didn't answer. */
async function solBalance(rpc, addr) {
  const r = await rpcCall(rpc, "getBalance", [addr, { commitment: "confirmed" }]);
  return typeof r?.value === "number" ? r.value / 1e9 : null;
}

/**
 * USDC balance, in USDC (6dp). Sums every token account of the mint (jsonParsed),
 * so it is exact in BigInt space before the single conversion. null if the RPC
 * didn't answer — an unreadable wallet must never print as an empty one.
 */
async function usdcBalance(rpc, addr, chainId = SOLANA_MAINNET) {
  const mint = chainId === SOLANA_DEVNET ? USDC_MINT_DEVNET : USDC_MINT;
  const r = await rpcCall(rpc, "getTokenAccountsByOwner", [addr, { mint }, { encoding: "jsonParsed" }]);
  if (!r || !Array.isArray(r.value)) return null;
  try {
    let raw = 0n;
    for (const a of r.value) raw += BigInt(a?.account?.data?.parsed?.info?.tokenAmount?.amount ?? "0");
    return Number(raw) / 1e6;
  } catch {
    return null;
  }
}

/** Is warden's live-trading master switch on? Mirrors the worker's file > env > default(off). */
function liveTradingOn(s) {
  if (typeof s.liveTradingEnabled === "boolean") return s.liveTradingEnabled;
  const e = (process.env.WARDEN_LIVE_TRADING ?? "").toLowerCase();
  return e === "1" || e === "true";
}

/** GET with a timeout; returns { ok, status, json } and never throws. */
async function getJson(url, headers = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url, { headers, signal: controller.signal });
    let json = null;
    try {
      json = await res.json();
    } catch {
      /* non-JSON body */
    }
    return { ok: res.ok, status: res.status, json };
  } catch {
    return { ok: false, status: 0, json: null };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * `warden wallets` — every wallet this machine knows about, live + archived,
 * with what each one actually holds. The answer to "where did my other wallet go?"
 */
async function wallets() {
  await banner("every wallet on this machine");
  ensureHome();
  const s = readJson(SETTINGS) ?? {};

  const seen = new Set();
  const list = [];
  const current = readJson(GRANT);
  if (current?.wallet) {
    list.push({ g: current, active: true });
    seen.add(current.wallet);
  }
  for (const g of await archivedWallets()) {
    if (!seen.has(g.wallet)) {
      list.push({ g, active: false });
      seen.add(g.wallet);
    }
  }

  if (list.length === 0) {
    warn("no wallets on this machine yet.");
    console.log(`  create one at ${bold("http://localhost:3100/grant")}
`);
    return;
  }

  console.log();
  for (const { g, active } of list) {
    const rpc = rpcFor(s, g.chainId);
    const [usdc, sol] = await Promise.all([usdcBalance(rpc, g.wallet, g.chainId), solBalance(rpc, g.wallet)]);
    const key = g.secretKey ? green("🔑 secret key on disk") : red("⚠ no secret key — not recoverable here");
    const net = g.chainId === SOLANA_DEVNET ? "devnet" : "mainnet-beta";
    console.log(`  ${active ? green("● active ") : dim("○ archived")}  ${bold(g.wallet)} ${dim(`· ${net}`)}`);
    console.log(
      `     ${bold(usdc === null ? "?" : `${usdc.toFixed(2)} USDC`)} · ${sol === null ? "?" : `${sol.toFixed(4)} SOL`}  ${key}`,
    );
    console.log(`     ${dim(solscanAccount(g.chainId, g.wallet))}`);
  }
  console.log(
    `
  ${c.gold(c.arrow)} ${dim("move funds out:")} ${bold("warden recover sweep <your-address>")}
` +
      `  ${c.gold(c.arrow)} ${dim("put one back to work:")} ${bold("http://localhost:3100/grant")}
`,
  );
}

// ─────────────────────────────────────────────────────────────── welcome ──

/** Animated welcome — the delightful first thing after install. */
async function welcome() {
  await banner("your agent is ready");
  console.log(
    `  ${bold("set up.")} create your first agent:\n\n` +
      `     ${bold(c.lime("warden onboard"))}   ${dim("set it up — RPC, strategy, basket (paper mode first)")}\n` +
      `     ${bold(c.lime("warden start"))}     ${dim("open the dashboard (localhost:3100) + start the worker")}\n\n` +
      `  ${c.gold(c.arrow)} ${dim("your keys · loss bounded by what you fund · every swap simulated first · paper by default")}\n` +
      `  ${c.gold(c.arrow)} ${dim("learn more:")} ${bold("https://TODO-your-domain.example")}\n`,
  );
}

/**
 * Show the welcome once, the first time any command runs after install.
 * Marker lives in ~/.warden so a reinstall (fresh home) re-greets.
 */
async function maybeFirstRun(cmd) {
  if (existsSync(WELCOMED)) return;
  try {
    ensureHome();
    writeFileSync(WELCOMED, new Date().toISOString(), "utf8");
  } catch {
    return; // can't write marker → skip rather than greet every run
  }
  // These already open with their own banner (onboard/start/welcome) or the
  // help banner (bare command) — a second one would just be noise. First-run
  // greeting is for the commands that otherwise start cold.
  if (cmd === undefined || ["welcome", "onboard", "start"].includes(cmd)) return;
  await welcome();
  console.log(dim("  ─────────────────────────────────────────────\n"));
}

// ─────────────────────────────────────────────────────────────── onboard ──

async function onboard() {
  await banner("set up your agent · quote, inspect, simulate, then sign");
  console.log(
    `  ${dim("your keys · loss bounded by what you fund · every swap simulated first · paper by default")}\n` +
      `  ${bold("Every step here is optional.")} Press Enter through them all and your agent\n` +
      `  starts in ${green("paper mode")} — real live prices, simulated fills, zero funds. Live\n` +
      `  trading is OFF until you switch it on yourself (see the end of this wizard).\n\n` +
      `  Everything you tell me is stashed in ${dim(HOME)} — yours, outside the install.\n` +
      `  Blank answers keep what's saved. Ctrl+C to back out anytime.\n`,
  );

  const major = Number(process.versions.node.split(".")[0]);
  if (major < 22) {
    bad(`Node ${process.versions.node} — warden needs Node 22+ (node:sqlite). Install from nodejs.org and rerun.`);
    process.exit(1);
  }
  if (!existsSync(path.join(ROOT, "node_modules"))) {
    bad("install incomplete — node_modules missing next to the package. Reinstall: npm install -g warden");
    process.exit(1);
  }

  ensureHome();
  const current = readJson(SETTINGS) ?? {};
  const p = makePrompter();
  const keep = (has) => dim(has ? ` [saved — blank keeps it]` : ` [blank skips]`);

  console.log(bold(`\n  ${c.arrow} 1/4 · connect to Solana`) + dim("  (optional — public endpoints work to start)"));
  console.log(dim("  The public Solana RPC is rate-limited and will throttle a once-a-minute agent. A free private"));
  console.log(dim("  RPC (") + bold("helius.dev") + dim(", Triton, QuickNode) is advised. Paste its full https URL — the key is part of it."));
  const rpcUrl = (await p.ask(`  mainnet RPC URL${keep(current.rpcMainnet)}: `)).trim();
  if (rpcUrl) {
    if (/^https?:\/\//i.test(rpcUrl)) current.rpcMainnet = rpcUrl;
    else warn("that doesn't look like an http(s) URL — ignoring it");
  }
  console.log(dim("  Jupiter is the swap venue. It works without a key; a free one (") + bold("portal.jup.ag") + dim(") raises the rate limit."));
  const jupKey = (await p.askSecret(`  Jupiter API key${keep(current.jupiterApiKey)}: `)).trim();
  if (jupKey) current.jupiterApiKey = jupKey;

  console.log(bold(`\n  ${c.arrow} 2/4 · give it a brain`) + dim("  (optional — free to test)"));
  // Mirrors packages/core/src/llm-providers.ts. Kept inline because this CLI is
  // plain ESM and can't import the TS core. keyField routes the key to the field
  // the worker reads: groq/anthropic keep their classic fields, the rest use llmApiKey.
  const LLM_PROVIDERS = [
    { id: "gateway", label: "Hosted gateway (unconfigured)", keyField: "llmApiKey", modelField: "llmProviderModel", def: "gateway-fast", key: "merrymen-gateway-production.up.railway.app/claim", needsKey: true },
    { id: "groq", label: "Groq", keyField: "groqApiKey", modelField: "groqModel", def: "llama-3.3-70b-versatile", key: "console.groq.com/keys", free: true, needsKey: true },
    { id: "openai", label: "OpenAI", keyField: "llmApiKey", modelField: "llmProviderModel", def: "gpt-4o-mini", key: "platform.openai.com/api-keys", needsKey: true },
    { id: "anthropic", label: "Anthropic (Claude)", keyField: "anthropicApiKey", modelField: "llmModel", def: "claude-opus-4-8", key: "console.anthropic.com/settings/keys", needsKey: true },
    { id: "google", label: "Google Gemini", keyField: "llmApiKey", modelField: "llmProviderModel", def: "gemini-2.0-flash", key: "aistudio.google.com/apikey", free: true, needsKey: true },
    { id: "xai", label: "xAI (Grok)", keyField: "llmApiKey", modelField: "llmProviderModel", def: "grok-2-latest", key: "console.x.ai", needsKey: true },
    { id: "deepseek", label: "DeepSeek", keyField: "llmApiKey", modelField: "llmProviderModel", def: "deepseek-chat", key: "platform.deepseek.com/api_keys", needsKey: true },
    { id: "mistral", label: "Mistral", keyField: "llmApiKey", modelField: "llmProviderModel", def: "mistral-large-latest", key: "console.mistral.ai/api-keys", needsKey: true },
    { id: "openrouter", label: "OpenRouter", keyField: "llmApiKey", modelField: "llmProviderModel", def: "meta-llama/llama-3.3-70b-instruct", key: "openrouter.ai/keys", needsKey: true },
    { id: "together", label: "Together AI", keyField: "llmApiKey", modelField: "llmProviderModel", def: "meta-llama/Llama-3.3-70B-Instruct-Turbo", key: "api.together.ai/settings/api-keys", needsKey: true },
    { id: "perplexity", label: "Perplexity", keyField: "llmApiKey", modelField: "llmProviderModel", def: "sonar", key: "perplexity.ai/settings/api", needsKey: true },
    { id: "cerebras", label: "Cerebras", keyField: "llmApiKey", modelField: "llmProviderModel", def: "llama-3.3-70b", key: "cloud.cerebras.ai", free: true, needsKey: true },
    { id: "fireworks", label: "Fireworks", keyField: "llmApiKey", modelField: "llmProviderModel", def: "accounts/fireworks/models/llama-v3p3-70b-instruct", key: "fireworks.ai/account/api-keys", needsKey: true },
    { id: "ollama", label: "Ollama (local)", keyField: "llmApiKey", modelField: "llmProviderModel", def: "llama3.1", key: "ollama.com/download", needsKey: false },
    { id: "custom", label: "Custom (OpenAI-compatible)", keyField: "llmApiKey", modelField: "llmProviderModel", def: "", key: "", needsKey: true, custom: true },
  ];
  console.log(dim("  Pick who powers plain-English chat + the AI strategist. Free: Groq, Google, Cerebras. Local (no key): Ollama."));
  LLM_PROVIDERS.forEach((prov, i) =>
    console.log(
      `  ${i + 1}. ${prov.label}${prov.free ? green(" free") : ""}${prov.needsKey === false ? dim(" · local") : ""}${prov.id === (current.llmProvider ?? "groq") ? green(" ← current") : ""}`,
    ),
  );
  const brainPick = (await p.ask(`  pick 1-${LLM_PROVIDERS.length} [blank keeps current]: `)).trim();
  const brainIdx = Number(brainPick) - 1;
  const chosen =
    brainPick && Number.isInteger(brainIdx) && LLM_PROVIDERS[brainIdx]
      ? LLM_PROVIDERS[brainIdx]
      : (LLM_PROVIDERS.find((x) => x.id === (current.llmProvider ?? "groq")) ?? LLM_PROVIDERS[0]);
  current.llmProvider = chosen.id;
  if (chosen.custom) {
    const base = (await p.ask(`  base URL (OpenAI-compatible /v1)${keep(current.llmBaseUrl)}: `)).trim();
    if (base) current.llmBaseUrl = base;
  }
  if (chosen.needsKey === false) {
    console.log(dim(`  ${chosen.label} runs on your machine — no key needed. Install/run it: `) + bold(chosen.key));
  } else {
    if (chosen.key) console.log(dim("  Grab a key at ") + bold(chosen.key) + dim("."));
    const brainKey = (await p.askSecret(`  ${chosen.label} API key${keep(current[chosen.keyField])}: `)).trim();
    if (brainKey) current[chosen.keyField] = brainKey;
  }
  const modelPrompt = current[chosen.modelField] || chosen.def || "provider default";
  const brainModel = (await p.ask(`  model [${modelPrompt}]: `)).trim();
  if (brainModel) current[chosen.modelField] = brainModel;

  console.log(bold(`\n  ${c.arrow} 3/4 · pick a strategy`));
  const custom = await listCustom();
  const all = [...BUILTINS, ...custom];
  all.forEach((s, i) =>
    console.log(
      `  ${i + 1}. ${s}${custom.includes(s) ? dim(" (yours)") : ""}${s === (current.strategy ?? "steady-basket") ? green(" ← current") : ""}`,
    ),
  );
  console.log(dim(`  write your own: warden strategy new <name>  (template lands in ${STRATEGIES})`));
  const pick = (await p.ask(`  pick 1-${all.length} [blank keeps current]: `)).trim();
  const idx = Number(pick) - 1;
  if (pick && Number.isInteger(idx) && all[idx]) current.strategy = all[idx];

  console.log(bold(`\n  ${c.arrow} 4/4 · the loot`) + dim("  (basket — equal-weighted)"));
  const symbols = knownSymbols();
  console.log(dim(`  available: ${symbols.join(" ")}`));
  console.log(dim("  other tokens: add any base58 mint in /settings (liquidity floor applies — mints are case-sensitive)."));
  const basketNow = (current.basketSymbols ?? ["SOL"]).join(",");
  const basket = (await p.ask(`  symbols, comma-separated [${basketNow}]: `)).trim();
  if (basket) {
    const chosen = basket.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
    const unknown = chosen.filter((s) => !symbols.includes(s));
    if (unknown.length) warn(`ignoring unknown symbols: ${unknown.join(", ")}`);
    const valid = chosen.filter((s) => symbols.includes(s));
    if (valid.length) current.basketSymbols = valid;
  }

  console.log(bold(`\n  ${c.arrow} connect Telegram`) + dim("  (chat with your agent — optional)"));
  console.log(dim("  Create a bot: message @BotFather in Telegram, send /newbot, copy the token."));
  console.log(dim("  Then finish linking from the dashboard settings, or leave blank to skip."));
  const tgToken = (await p.askSecret(`  Telegram bot token${keep(current.telegramBotToken)}: `)).trim();
  if (tgToken) {
    current.telegramBotToken = tgToken;
    current.telegramEnabled = true;
    ok("telegram enabled — you'll link your chat from the dashboard");
  }

  p.close();
  const s = spinner("stashing your plans in the hollow oak");
  writeSettings(current);
  await new Promise((r) => setTimeout(r, 400));
  s.succeed(`stashed ${dim(SETTINGS)}`);

  console.log(`
${bold(`  ${c.arrow} next steps`)}
  1. ${bold("warden start")} — opens the dashboard at http://localhost:3100 + starts the worker
  2. at ${bold("/grant")}, create your agent wallet (a local capped hot wallet) and set its caps
  3. ${bold("paper first.")} Out of the box nothing is signed: every approved trade is a simulated
     fill at live prices. Watch it for a while — the scoreboard is honest about paper vs live.
  4. run a dry check: ${bold("warden selftest")} ${dim("(real Jupiter quote + simulation, never sends)")}
  5. check anytime: ${bold("warden doctor")} · tune it: ${dim("http://localhost:3100/settings")}

  ${bold("going live (optional, deliberate)")}
  ${dim("Caps are enforced by warden's own code, NOT on-chain. The agent holds a hot key, so the")}
  ${dim("most it can ever lose is what you send to its address. Send only what you can afford to lose:")}
  ${dim("USDC for trading + a little SOL (~0.05) for fees. Then set")} ${bold("liveTradingEnabled")} ${dim("to true in")}
  ${dim("/settings (or WARDEN_LIVE_TRADING=1). It is off by default and warden never turns it on for you.")}

  ${dim("guide & docs:")} ${bold("https://TODO-your-domain.example")} ${dim("·")} ${dim("https://TODO-your-domain.example/docs")}
`);
}

/** Open a URL in the default browser, cross-platform. Best-effort, never throws. */
function openBrowser(url) {
  try {
    const [cmd, args] =
      process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : process.platform === "darwin"
          ? ["open", [url]]
          : ["xdg-open", [url]];
    spawn(cmd, args, { stdio: "ignore", detached: true, shell: false }).unref();
  } catch {
    // no browser to open (headless/server) — the URL is printed anyway
  }
}

// ───────────────────────────────────────────────────────────────── start ──

async function start() {
  ensureHome();
  warnIfOldNode();
  const noOpen = process.argv.includes("--no-open");
  // Bind localhost-only by default: the dashboard has no login and holds your
  // trading controls, so it must not be reachable from the LAN. Opt into
  // network access explicitly with WARDEN_HOST=0.0.0.0 (e.g. phone on your
  // home WiFi) — only on a network you trust.
  const host = process.env.WARDEN_HOST || "127.0.0.1";
  const url = "http://localhost:3100";
  await banner("starting up");
  const web = path.join(ROOT, "web");
  // Serve the prebuilt production app (next start), not dev-mode — the robust
  // distribution model. If the build is missing (a source install where the
  // prepare hook didn't run), build it once under a spinner.
  if (!existsSync(path.join(web, ".next", "BUILD_ID"))) {
    try {
      await withSpinner("raising the dashboard (first-run build, ~15s)", async () => {
        const b = toolSpawn(localBin("next"), ["build"], { cwd: web }, true);
        if (b.status !== 0) throw new Error("build failed");
      });
    } catch {
      bad("the dashboard won't stand (dashboard build failed) — the worker still runs via `warden selftest`.");
      process.exit(1);
    }
  }

  let opened = false;
  const openOnce = () => {
    if (opened || noOpen) return;
    opened = true;
    console.log(`\n  ${c.green(c.arrow)} dashboard's open — ${c.bold(url)} ${dim("(opening your browser…)")}\n`);
    openBrowser(url);
  };

  // Next serves from the app dir as cwd; the worker runs from ROOT.
  // The WORKER is supervised: a crash (a bad tick, an RPC blip) auto-restarts
  // with backoff instead of leaving a silently-dead worker. The dashboard is not
  // — a broken build should fail visibly, not crash-loop.
  let shuttingDown = false;
  const children = new Set();
  let workerRestarts = 0;

  const specs = [
    { name: "dashboard", bin: localBin("next"), args: ["start", "-p", "3100", "-H", host], cwd: web, supervise: false },
    { name: "worker", bin: localBin("tsx"), args: [path.join(ROOT, "worker", "src", "index.ts")], cwd: ROOT, supervise: true },
  ];

  function launch(spec) {
    const startedAt = Date.now();
    const child = toolSpawn(spec.bin, spec.args, { cwd: spec.cwd });
    children.add(child);
    const pipe = (stream, sink) =>
      stream.on("data", (chunk) => {
        const text = String(chunk);
        if (spec.name === "dashboard" && /Ready|started server|Local:/i.test(text)) openOnce();
        text
          .split(/\r?\n/)
          .filter((l) => l.trim())
          .forEach((l) => sink.write(`${dim(`[${spec.name}]`)} ${l}\n`));
      });
    pipe(child.stdout, process.stdout);
    pipe(child.stderr, process.stderr);
    child.on("exit", (code) => {
      children.delete(child);
      console.log(`${dim(`[${spec.name}]`)} exited (${code})`);
      if (shuttingDown || !spec.supervise) return;
      // A long-lived run that then dies is a fresh incident, not a crash loop.
      if (Date.now() - startedAt > 60_000) workerRestarts = 0;
      workerRestarts += 1;
      if (workerRestarts > 8) {
        bad("the worker keeps crashing right after starting — fix the error above, then `warden start`.");
        return;
      }
      const delay = Math.min(30_000, 1_000 * 2 ** Math.min(workerRestarts, 5));
      warn(`worker stopped — restarting in ${Math.round(delay / 1000)}s (restart #${workerRestarts})`);
      setTimeout(() => {
        if (!shuttingDown) launch(spec);
      }, delay);
    });
  }

  specs.forEach(launch);
  // Fallback: open even if we never matched a ready line.
  setTimeout(openOnce, 12_000);

  console.log(dim("  Ctrl+C stops both.\n"));
  const stop = () => {
    shuttingDown = true;
    console.log(`\n  ${c.gold(c.arrow)} stopping…`);
    children.forEach((ch) => ch.kill("SIGINT"));
    setTimeout(() => process.exit(0), 500);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

/** Print the installed version — so you can tell what build is running. */
function version() {
  try {
    const pkg = readJson(path.join(ROOT, "package.json"));
    console.log(`warden v${pkg?.version ?? "unknown"}`);
  } catch {
    console.log("warden (version unknown)");
  }
}

// ──────────────────────────────────────────────────────────────── doctor ──

/**
 * Prove the grant's secretKey really derives its wallet, using the worker's own
 * keypairFromGrant (the same check the live executor makes before signing).
 * Spawned through tsx — this CLI carries no Solana libraries. The secret never
 * leaves the child: only "OK" or an error message comes back. Returns "ok",
 * "skip" (couldn't run tsx) or the error text.
 */
function checkGrantKey() {
  try {
    const code =
      "const g=JSON.parse(process.getBuiltinModule('fs').readFileSync(process.env.WARDEN_CHECK_GRANT,'utf8'));" +
      "import(process.env.WARDEN_CHECK_MODULE).then(m=>{try{m.keypairFromGrant(g);console.log('OK')}catch(e){console.log('ERR '+e.message)}})";
    const r = toolSpawn(
      localBin("tsx"),
      ["--eval", code],
      {
        cwd: ROOT,
        encoding: "utf8",
        env: {
          ...process.env,
          WARDEN_CHECK_GRANT: GRANT,
          WARDEN_CHECK_MODULE: pathToFileURL(path.join(ROOT, "worker", "src", "solana.ts")).href,
        },
      },
      true,
    );
    const out = String(r.stdout ?? "");
    if (/^OK/m.test(out)) return "ok";
    const m = out.match(/^ERR (.*)$/m);
    return m ? m[1] : "skip";
  } catch {
    return "skip";
  }
}

async function doctor() {
  console.log(`\n${bold(`  ${c.arrow} rig check`)}  ${dim("is everything set up correctly?")}\n`);
  ensureHome();
  const s = readJson(SETTINGS) ?? {};

  nodeVersionOk()
    ? ok(`node ${process.versions.node}`)
    : bad(`node ${process.versions.node} — need ${NODE_MIN.join(".")}+ for node:sqlite (run: warden setup)`);
  const npmV = sh("npm", ["--version"]);
  npmV ? ok(`npm ${npmV}`) : warn("npm not found on PATH — reinstall Node (run: warden setup)");
  const binDir = npmGlobalBinDir();
  if (binDir && !onPath(binDir)) warn(`npm global bin not on PATH — "command not found" trap (run: warden setup)`);
  existsSync(path.join(ROOT, "node_modules")) ? ok("package install complete") : bad("node_modules missing — reinstall");
  console.log(`  ${dim(`package: ${ROOT}`)}`);
  console.log(`  ${dim(`home:    ${HOME}`)}`);

  existsSync(SETTINGS) ? ok("settings present") : warn("no settings yet — run: warden onboard");
  const paperOn = s.paperTradingEnabled !== false;
  const live = liveTradingOn(s);
  live
    ? warn("live trading is ON — approved swaps are signed with the hot wallet and sent. Loss is bounded only by what the wallet holds.")
    : paperOn
      ? ok("live trading OFF (default) — 📜 paper mode: simulated fills at live prices, nothing signs")
      : warn("live trading OFF and paper trading off — the agent will quote and check but never fill");
  // The four things that silently mute the bot / idle the brain:
  const hasLlm = !!(
    s.groqApiKey ||
    s.anthropicApiKey ||
    s.llmApiKey ||
    s.llmProvider === "ollama" ||
    process.env.GROQ_API_KEY ||
    process.env.ANTHROPIC_API_KEY ||
    process.env.WARDEN_LLM_API_KEY
  );
  const brainName = s.llmProvider
    ? s.llmProvider
    : s.anthropicApiKey || process.env.ANTHROPIC_API_KEY
      ? "anthropic"
      : "groq";
  hasLlm
    ? ok(`AI brain set (${brainName})`)
    : warn("no AI provider key — plain-English chat + llm-strategist idle. Pick one in /settings (free: Groq, Google, Cerebras; local: Ollama).");
  if (s.telegramBotToken || process.env.WARDEN_TELEGRAM_BOT_TOKEN) {
    s.telegramEnabled === false
      ? warn("Telegram token set but DISABLED — enable it in /settings so the bot answers")
      : Array.isArray(s.telegramAllowlist) && s.telegramAllowlist.length
        ? ok(`Telegram on and linked (${s.telegramAllowlist.length} chat${s.telegramAllowlist.length > 1 ? "s" : ""})`)
        : warn("Telegram on but nobody linked — send /link <code> from the dashboard to claim it");
  } else {
    warn("no Telegram token — chat/control off (optional; add one in /settings)");
  }
  if (process.platform === "win32") {
    const pol = sh("powershell", ["-NoProfile", "-Command", "Get-ExecutionPolicy"]);
    pol && /Restricted|AllSigned/i.test(pol)
      ? bad(`PowerShell policy is ${pol.trim()} — 'warden' scripts are blocked. Fix: Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`)
      : ok(`PowerShell script policy ok (${(pol || "unknown").trim()})`);
  }

  const grant = readJson(GRANT);
  const grantChain = grant?.chainId === SOLANA_DEVNET ? SOLANA_DEVNET : SOLANA_MAINNET;
  const rpcMain = rpcFor(s, SOLANA_MAINNET);
  const rpcLabel = rpcMain === RPC_MAINNET ? "public RPC (rate-limited — a private one is advised)" : "custom RPC";

  const sp1 = spinner("checking Solana RPC (mainnet-beta)");
  const health = await rpcCall(rpcMain, "getHealth");
  const slot = await rpcCall(rpcMain, "getSlot", [{ commitment: "confirmed" }]);
  health === "ok" || typeof slot === "number"
    ? sp1.succeed(`mainnet RPC reachable ${dim(`slot ${typeof slot === "number" ? slot.toLocaleString() : "?"} · ${rpcLabel}`)}`)
    : sp1.fail("mainnet RPC unreachable — set a working rpcMainnet in /settings or `warden onboard`");
  if (rpcMain === RPC_MAINNET) warn("using the public Solana RPC — it will throttle 1-minute ticks; get a free Helius/Triton URL");
  if (grant && grantChain === SOLANA_DEVNET) {
    const sp1b = spinner("checking Solana RPC (devnet)");
    const dslot = await rpcCall(rpcFor(s, SOLANA_DEVNET), "getSlot", [{ commitment: "confirmed" }]);
    typeof dslot === "number" ? sp1b.succeed(`devnet RPC reachable ${dim(`slot ${dslot.toLocaleString()}`)}`) : sp1b.fail("devnet RPC unreachable");
  }

  const sp2 = spinner("checking Jupiter (quote 0.1 SOL → USDC)");
  const jupKey = s.jupiterApiKey || process.env.WARDEN_JUPITER_API_KEY;
  let jq = await getJson(JUP_QUOTE_URL, jupKey ? { "x-api-key": jupKey } : {});
  if (!jq.ok && (jq.status === 0 || jq.status >= 500)) jq = await getJson(JUP_QUOTE_URL, jupKey ? { "x-api-key": jupKey } : {}); // one retry on a transient 5xx
  jq.ok && jq.json?.outAmount
    ? sp2.succeed(`Jupiter quote ok ${dim(`0.1 SOL ≈ ${(Number(jq.json.outAmount) / 1e6).toFixed(2)} USDC${jupKey ? " · API key set" : " · keyless"}`)}`)
    : sp2.fail(`Jupiter quote failed${jq.status ? ` (HTTP ${jq.status})` : " (unreachable)"} — live swaps can't be priced; paper mode still works on DexScreener`);

  const sp3 = spinner("checking DexScreener prices");
  const dx = await getJson(DEXSCREENER_URL);
  Array.isArray(dx.json?.pairs) && dx.json.pairs.length
    ? sp3.succeed(`DexScreener reachable ${dim(`${dx.json.pairs.length} SOL pairs`)}`)
    : sp3.fail(`DexScreener unreachable${dx.status ? ` (HTTP ${dx.status})` : ""} — the agent has no price source`);

  if (!grant) {
    warn("no grant — create the agent wallet at http://localhost:3100/grant");
  } else {
    const left = grant.expiresAt - Math.floor(Date.now() / 1000);
    const addrOk = typeof grant.wallet === "string" && BASE58_ADDRESS.test(grant.wallet);
    if (!addrOk) {
      bad("grant wallet is not a valid base58 address — the grant file is corrupt; recreate it at /grant");
    } else {
      const keyCheck = checkGrantKey();
      if (keyCheck === "ok") ok("grant secret key matches its wallet address");
      else if (keyCheck === "skip") warn("couldn't verify the grant key (tsx unavailable) — run: warden selftest");
      else bad(`grant key check failed — ${keyCheck}`);
      left > 0
        ? ok(`grant armed for ${grant.wallet.slice(0, 8)}… (${grantChain === SOLANA_DEVNET ? "devnet" : "mainnet-beta"}, expires in ${Math.floor(left / 86400)}d ${Math.floor((left % 86400) / 3600)}h)`)
        : bad("grant EXPIRED — create a new one at /grant");
      if (grantChain === SOLANA_DEVNET && live) warn("live trading needs a mainnet grant (Jupiter has no devnet market) — this agent stays on paper");
      const rpc = rpcFor(s, grantChain);
      const [sol, usdc] = await Promise.all([solBalance(rpc, grant.wallet), usdcBalance(rpc, grant.wallet, grantChain)]);
      if (sol === null || usdc === null) warn("couldn't read the wallet's balances from the RPC");
      else {
        console.log(`  ${dim(`wallet holds ${usdc.toFixed(2)} USDC · ${sol.toFixed(4)} SOL`)}`);
        if (live && sol < 0.01) warn("live trading is on but the wallet has under 0.01 SOL — it can't pay fees (fund it with ~0.05 SOL)");
        if (live && usdc === 0) warn("live trading is on but the wallet holds no USDC — nothing to trade with");
      }
    }
  }

  const hb = readJson(HEARTBEAT);
  if (hb && Math.floor(Date.now() / 1000) - hb.at < 90)
    ok(`worker alive (heartbeat ${Math.floor(Date.now() / 1000) - hb.at}s ago, slot ${hb.block}${hb.mode ? `, mode ${hb.mode}` : ""})`);
  else warn("worker not running (no heartbeat in 90s) — warden start");

  existsSync(DB) ? ok("ledger present (~/.warden/warden.db)") : warn("no ledger yet — appears after the worker's first tick");

  const custom = await listCustom();
  const strategy = s.strategy ?? "steady-basket";
  if (BUILTINS.includes(strategy)) ok(`strategy: ${strategy} (builtin)`);
  else if (custom.includes(strategy)) ok(`strategy: ${strategy} (yours, ~/.warden/strategies/${strategy}.*)`);
  else bad(`strategy "${strategy}" is neither builtin nor in ${STRATEGIES} — the worker will idle with a warning`);
  if (custom.length) console.log(`  ${dim(`your strategies: ${custom.join(", ")}`)}`);

  // telegram
  if (s.telegramBotToken && s.telegramEnabled) {
    const tg = await rpcTelegramGetMe(s.telegramBotToken);
    tg ? ok(`telegram: connected as @${tg}`) : bad("telegram: token set but getMe failed — check the token");
  } else if (s.telegramBotToken) {
    warn("telegram: token set but disabled — enable it in the dashboard");
  } else {
    console.log(`  ${dim("telegram: not configured (optional — set it up in the dashboard)")}`);
  }

  // auto-start. Installed and running are different facts, and reporting only
  // the first is how an owner believes their agent survived a reboot when it
  // didn't. Purely informational — doctor never changes anything.
  const svc = serviceStatus();
  if (!svc.installed) {
    console.log(`  ${dim("auto-start: not installed — `warden service install` to start on login")}`);
  } else if (svc.running) {
    ok(`auto-start: installed and running (${svc.where})`);
  } else {
    warn(`auto-start: installed but not running right now — starts at your next login`);
  }
  console.log();
}

/** getMe against the Bot API for `doctor`; returns @username or null. */
async function rpcTelegramGetMe(token) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/getMe`, { signal: controller.signal });
    const j = await res.json();
    return j && j.ok && j.result && j.result.username ? j.result.username : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// ──────────────────────────────────────────────────────────────── status ──

async function status() {
  console.log(`\n${bold(`  ${c.arrow} status`)}\n`);
  const hb = readJson(HEARTBEAT);
  const now = Math.floor(Date.now() / 1000);
  const set = readJson(SETTINGS) ?? {};
  const live = liveTradingOn(set);
  if (hb && now - hb.at < 90) ok(`worker alive — heartbeat ${now - hb.at}s ago at slot ${hb.block}`);
  else warn("worker not running");
  const mode = hb?.mode ?? (live ? "live" : "paper");
  console.log(
    `  mode: ${/live/i.test(mode) || live ? red(bold("LIVE")) + dim(" — real swaps, signed by the hot wallet") : green("paper") + dim(" — simulated fills at live prices, nothing signs")}`,
  );
  if (hb?.at) console.log(`  last heartbeat: ${dim(new Date(hb.at * 1000).toISOString().replace("T", " ").slice(0, 19) + " UTC")}`);

  const grant = readJson(GRANT);
  if (grant) {
    const left = grant.expiresAt - now;
    const chainId = grant.chainId === SOLANA_DEVNET ? SOLANA_DEVNET : SOLANA_MAINNET;
    console.log(`  wallet ${bold(grant.wallet)} ${dim(chainId === SOLANA_DEVNET ? "devnet" : "mainnet-beta")}`);
    const rpc = rpcFor(set, chainId);
    const [sol, usdc] = await Promise.all([solBalance(rpc, grant.wallet), usdcBalance(rpc, grant.wallet, chainId)]);
    console.log(
      `  balance: ${usdc === null ? "?" : usdc.toFixed(2)} USDC · ${sol === null ? "?" : sol.toFixed(4)} SOL ${dim(solscanAccount(chainId, grant.wallet))}`,
    );
    console.log(`  caps: ${grant.caps.perTradeUsdg}/trade · ${grant.caps.dailyUsdg}/day · ${grant.caps.maxOpsPerDay} ops · breaker ${grant.caps.maxDrawdownPct}% · ${left > 0 ? `expires in ${Math.floor(left / 86400)}d` : red("EXPIRED")}`);
    console.log(dim("  caps are enforced by warden's worker, not on-chain — the wallet balance is the true maximum loss"));
  } else {
    warn("no grant — create the agent wallet at /grant");
  }

  try {
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(DB, { readOnly: true });
    const t = db.prepare("SELECT COUNT(*) AS n, SUM(status='landed') AS landed FROM trades").get();
    const eq = db.prepare("SELECT equity_usdg, datetime(at,'unixepoch') AS at FROM equity ORDER BY at DESC, id DESC LIMIT 1").get();
    const events = db.prepare("SELECT level, message, datetime(created_at,'unixepoch') AS at FROM events ORDER BY created_at DESC, id DESC LIMIT 3").all();
    console.log(`  trades: ${t?.landed ?? 0} landed / ${t?.n ?? 0} attempts`);
    if (eq) console.log(`  equity: ${Number(eq.equity_usdg).toFixed(2)} USDC ${dim(`(${eq.at} UTC)`)}`);
    if (events.length) {
      console.log(dim("  recent:"));
      for (const e of events) console.log(`    ${dim(e.at)} [${e.level}] ${e.message.slice(0, 100)}`);
    }
    db.close();
  } catch {
    console.log(dim("  no ledger yet"));
  }
  console.log();
}

// ────────────────────────────────────────────────────────────── strategy ──

const TEMPLATE = (name) => `/**
 * ${name} — your strategy. Hot-reloads on save; crash-isolated; every intent
 * you return is validated, then policy-capped, quoted, inspected and simulated
 * before anything is signed (and in paper mode, never signed at all). You
 * propose; the policy disposes. See README.md and example-dip-buyer.mjs in
 * this folder.
 *
 * No imports needed — ctx injects the registry:
 *   ctx.tokenBySymbol.SOL · ctx.CASH.USDC · ctx.JUPITER.programId
 *   ctx.STOCK_TOKENS · ctx.usdg(25) → 25_000_000n
 * Units: USDC = 6dp bigint · token balances = the token's own decimals ·
 * prices = 12dp bigint. Mints are case-sensitive base58 — never fold case.
 */

export default {
  name: "${name}",

  tick(snap, ctx) {
    if (!snap.networkUp) return [];

    // your logic here — e.g. buy 10 USDC of SOL when you like the setup:
    // return [{
    //   kind: "swap",
    //   target: ctx.JUPITER.programId,
    //   sellToken: ctx.CASH.USDC,
    //   buyToken: ctx.tokenBySymbol.SOL,
    //   sellAmountRaw: ctx.usdg(10),
    //   notionalUsdg: ctx.usdg(10),
    // }];

    return [];
  },
};
`;

async function strategyCmd(sub, name) {
  ensureHome();
  if (sub === "list") {
    console.log(bold("builtin"));
    BUILTINS.forEach((s) => console.log(`  ${s}`));
    const custom = await listCustom();
    console.log(bold("yours") + dim(` (${STRATEGIES})`));
    custom.length ? custom.forEach((s) => console.log(`  ${s}`)) : console.log(dim("  none yet — warden strategy new <name>"));
    return;
  }
  if (sub === "new") {
    if (!name || !/^[A-Za-z0-9_-]{1,64}$/.test(name)) {
      bad("usage: warden strategy new <name>   (letters, digits, - and _ only)");
      process.exit(1);
    }
    if (BUILTINS.includes(name)) {
      bad(`"${name}" is a builtin — pick another name`);
      process.exit(1);
    }
    const file = path.join(STRATEGIES, `${name}.mjs`);
    if (existsSync(file)) {
      bad(`${file} already exists — refusing to overwrite`);
      process.exit(1);
    }
    writeFileSync(file, TEMPLATE(name), "utf8");
    ok(`created ${file}`);
    console.log(`  edit it, then select "${name}" in /settings or: warden onboard`);
    return;
  }
  bad("usage: warden strategy <list|new> [name]");
  process.exit(1);
}

// ────────────────────────────────────────────────────────── selftest/kill ──

function selftest() {
  console.log(`\n  ${bold(`${c.arrow} one arrow through the whole pipeline`)} ${dim("grant → policy → Jupiter quote → inspect → simulate (never sends)")}\n`);
  const child = toolSpawn(localBin("tsx"), [path.join(ROOT, "worker", "src", "index.ts"), "--selftest"], {
    cwd: ROOT,
    stdio: "inherit",
  });
  child.on("exit", (code) => process.exit(code ?? 1));
}

async function kill() {
  if (!existsSync(GRANT)) {
    warn("no grant to kill — nothing is armed");
    return;
  }
  const p = makePrompter();
  const answer = (await p.ask(`  ${red("KILL THE AGENT")} — destroy the grant? The worker halts on its next tick. [y/N]: `)).trim().toLowerCase();
  p.close();
  if (answer === "y" || answer === "yes") {
    // Keep the wallet + its secret key before the grant goes — the kill switch
    // must never mean losing access to funds still sitting in the wallet.
    const archived = archiveCurrentGrant();
    rmSync(GRANT, { force: true });
    ok("grant destroyed — the worker stands down on the next tick");
    if (archived) {
      console.log(
        `  ${dim("wallet archived — funds stay reachable:")} ${bold("warden wallets")} ${dim("·")} ${bold("warden recover sweep <address>")}`,
      );
    }
  } else {
    console.log(dim("  stayed the hand — nothing touched"));
  }
}

// ───────────────────────────────────────────────────────────────── recover ──

/**
 * `warden recover` — get your money out of the hot wallet.
 *
 * The agent wallet is a plain Solana keypair stored in ~/.warden/grant.json, so
 * there is no smart-account detour: recovery is either exporting its secret key
 * (to import into Phantom/Solflare) or sweeping every SPL token + the SOL to an
 * address you control. Both are done by worker/src/recover-cli.ts, which reads
 * the grant itself — the secret never passes through this process, an argument
 * list or an env var. The child asks for its own typed confirmations.
 *
 *   warden recover export                  print the agent key (typed confirmation)
 *   warden recover sweep <address> [--yes] move everything to <address>
 */
function runRecover(args) {
  return new Promise((resolve) => {
    const child = toolSpawn(localBin("tsx"), [RECOVER_CLI, ...args], { cwd: ROOT, stdio: "inherit" });
    child.on("exit", (code) => resolve(code ?? 1));
    child.on("error", () => resolve(1));
  });
}

async function recover(args) {
  const [sub, ...more] = args;
  await banner("recover your funds");
  ensureHome();
  warnIfOldNode();
  if (!existsSync(RECOVER_CLI)) {
    bad(`${RECOVER_CLI} is missing — this install is incomplete (try: warden update)`);
    process.exit(1);
  }

  if (sub === "export") {
    console.log(
      `  ${dim("The agent wallet is a plain Solana keypair. Exporting prints its secret key so you can")}\n` +
        `  ${dim("import it into Phantom/Solflare. Anyone who sees it can take everything in the wallet.")}\n`,
    );
    process.exit(await runRecover(["export"]));
  }

  if (sub === "sweep") {
    const dest = more.find((a) => !a.startsWith("-"));
    if (!dest || !BASE58_ADDRESS.test(dest)) {
      bad("usage: warden recover sweep <destination-address> [--yes]   (a base58 Solana address you control)");
      process.exit(1);
    }
    const sweepArgs = ["sweep", dest, ...(more.includes("--yes") ? ["--yes"] : [])];
    console.log(
      `  ${dim("Moves every SPL token and the SOL out of the agent wallet to")} ${bold(dest)}${dim(".")}\n` +
        `  ${dim("Real and irreversible — double-check the address. Works even after the kill switch.")}\n`,
    );
    process.exit(await runRecover(sweepArgs));
  }

  console.log(`  ${bold("warden recover export")}                   ${dim("print the agent key (asks you to type a confirmation)")}`);
  console.log(`  ${bold("warden recover sweep <address> [--yes]")}  ${dim("move all tokens + SOL to an address you control")}\n`);
  console.log(dim("  see your wallets and balances first: warden wallets\n"));
  if (sub) process.exit(1);
}

// ──────────────────────────────────────────────────────── environment setup ──

const NODE_MIN = [22, 12]; // node:sqlite + the modern APIs the worker leans on

function nodeVersionOk(v = process.versions.node) {
  const [maj, min] = v.split(".").map(Number);
  return maj > NODE_MIN[0] || (maj === NODE_MIN[0] && min >= NODE_MIN[1]);
}

/** Run a command, capture trimmed stdout, never throw. null on any failure. */
function sh(cmd, args) {
  try {
    const r = spawnSync(cmd, args, { encoding: "utf8", shell: process.platform === "win32" });
    if (r.status === 0 && typeof r.stdout === "string") return r.stdout.trim();
  } catch {
    /* ignore */
  }
  return null;
}

/** The dir npm drops global CLIs into — what must be on PATH for `warden`. */
function npmGlobalBinDir() {
  const prefix = sh("npm", ["prefix", "-g"]);
  if (!prefix) return null;
  // Windows: the prefix dir itself holds the shims; POSIX: <prefix>/bin.
  return process.platform === "win32" ? prefix : path.join(prefix, "bin");
}

function onPath(dir) {
  if (!dir) return false;
  const norm = (p) =>
    process.platform === "win32" ? p.toLowerCase().replace(/[\\/]+$/, "") : p.replace(/\/+$/, "");
  return (process.env.PATH || "")
    .split(path.delimiter)
    .filter(Boolean)
    .map(norm)
    .includes(norm(dir));
}

/** The exact copy-paste line to put a dir on PATH for this OS. */
function pathFix(dir) {
  if (process.platform === "win32") {
    return `[Environment]::SetEnvironmentVariable("Path", [Environment]::GetEnvironmentVariable("Path","User") + ";${dir}", "User")`;
  }
  return `echo 'export PATH="${dir}:$PATH"' >> ~/.zshrc && source ~/.zshrc`;
}

/** How to install a modern Node on this OS. */
function nodeInstallHint() {
  if (process.platform === "win32") return "winget install OpenJS.NodeJS.LTS   (or https://nodejs.org)";
  if (process.platform === "darwin") return "brew install node   (or https://nodejs.org)";
  return "use nvm/fnm, or https://nodejs.org/en/download";
}

/**
 * `warden setup` — a rig check that runs even when things are broken:
 * Node version, npm, and the global-bin PATH trap that yields
 * "warden: command not found". Prints exact, copy-paste fixes.
 */
async function setup() {
  await banner("kit up — check your rig");
  console.log();

  const v = process.versions.node;
  if (nodeVersionOk(v)) {
    ok(`node ${v} ${dim(`(need ${NODE_MIN.join(".")}+)`)}`);
  } else {
    bad(`node ${v} is too old — warden needs ${NODE_MIN.join(".")}+ (node:sqlite)`);
    console.log(`      ${bold("install a newer Node:")} ${dim(nodeInstallHint())}`);
  }

  const npmV = sh("npm", ["--version"]);
  npmV
    ? ok(`npm ${npmV}`)
    : bad("npm not found — it ships with Node; (re)install Node from https://nodejs.org");

  const binDir = npmGlobalBinDir();
  if (!binDir) {
    warn("couldn't locate npm's global bin (npm prefix -g failed) — is npm on PATH?");
  } else if (onPath(binDir)) {
    ok(`global CLIs on PATH ${dim(binDir)}`);
  } else {
    bad('npm\'s global bin isn\'t on PATH — the "warden: command not found" trap');
    console.log(`      ${dim(binDir)}`);
    console.log(`      ${bold("fix once")} ${dim("(then open a NEW terminal):")}`);
    console.log(`      ${dim(pathFix(binDir))}`);
    console.log(`      ${dim("…or just prefix commands: ")}${bold("npx warden start")}`);
  }

  const resolved =
    process.platform === "win32" ? sh("where", ["warden"]) : sh("which", ["warden"]);
  resolved
    ? ok(`warden resolves ${dim(resolved.split(/\r?\n/)[0])}`)
    : warn("warden not yet resolvable by name — use the PATH fix above, or `npx warden`");

  console.log(`\n  ${c.gold(c.arrow)} ${dim("rig ready? → ")}${bold("warden onboard")}\n`);
}

/** Soft guard for commands that need a modern Node; warns, points to setup. */
function warnIfOldNode() {
  if (!nodeVersionOk()) {
    warn(
      `node ${process.versions.node} is below ${NODE_MIN.join(".")} — the worker needs node:sqlite. Run ${bold("warden setup")} for the fix.`,
    );
  }
}

/**
 * Self-update. A running dashboard/worker holds file locks inside the global
 * install, so a bare `npm i -g warden@latest` dies with EBUSY on Windows.
 * This stops the worker's child processes (NOT this CLI — the pattern matches
 * the nested node_modules the children run from), then upgrades from a cwd
 * OUTSIDE the install folder so nothing we hold can block npm's rename.
 */
async function update() {
  await banner("upgrading");
  if (process.platform === "win32") {
    // -Command text is unaffected by the .ps1 execution policy.
    const ps =
      "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | " +
      "Where-Object { $_.CommandLine -like '*warden\\node_modules\\*' -and $_.ProcessId -ne " + process.pid + " } | " +
      "ForEach-Object { Stop-Process -Id $_.ProcessId -Force }";
    spawnSync("powershell", ["-NoProfile", "-Command", ps], { stdio: "ignore" });
  } else {
    spawnSync("sh", ["-c", "pkill -f 'warden/node_modules' 2>/dev/null || true"], { stdio: "ignore" });
  }
  ok("stopped — any running dashboard/worker was killed");

  console.log(dim("  fetching the latest…\n"));
  const r =
    process.platform === "win32"
      ? spawnSync("cmd.exe", ["/c", "npm install -g warden@latest"], { stdio: "inherit", cwd: os.tmpdir() })
      : spawnSync("sh", ["-c", "npm install -g warden@latest"], { stdio: "inherit", cwd: os.tmpdir() });

  if (r.status === 0) {
    console.log(`\n  ${green("✓")} ${bold("upgraded.")} ride out again: ${bold(c.lime("warden start"))}\n`);
  } else {
    bad("upgrade failed — if it said EBUSY, close any terminal cd'd into the install folder and rerun warden update");
  }
}

/**
 * warden service install|uninstall|status — survive a logout and a reboot.
 *
 * The honest framing is repeated in the output rather than buried in docs: this
 * keeps the agent alive across logout, sleep and reboot. It cannot make it run
 * while the machine is OFF. The only real answer to that is a computer that
 * stays on — the owner's own always-on box, not us holding their keys.
 */
async function serviceCmd(sub) {
  await banner("service — keep it running");
  if (sub === "install") {
    const r = installService();
    if (!r.ok) {
      console.log(`  ${c.red("x")} couldn't install: ${r.detail}`);
      console.log(dim("    nothing was changed on your machine."));
      return;
    }
    console.log(`  ${c.green("+")} installed — ${r.detail}`);
    console.log(`
  Your agent now starts when you log in, and comes back after a reboot.

  ${bold("What this does NOT do:")} it can't run while the computer is off.
  Nothing survives that except a machine that stays on — your own always-on
  box if you want one. We're not going to hold your keys to do it for you.

  ${dim("undo any time:")} warden service uninstall`);
    return;
  }
  if (sub === "uninstall") {
    const r = uninstallService();
    console.log(r.ok ? `  ${c.green("+")} ${r.detail}` : `  ${c.gold("-")} ${r.detail}`);
    console.log(dim("    keys, settings and history untouched — only the auto-start was removed."));
    return;
  }
  const st = serviceStatus();
  if (!st.installed) {
    console.log(`  ${c.gold("-")} auto-start is not installed`);
    console.log(dim("    warden service install   — start on login, survive reboots"));
    return;
  }
  console.log(`  ${c.green("+")} installed — ${st.where}`);
  // Installed and running are different questions. Conflating them is how an
  // owner believes their agent is trading when it crashed hours ago.
  console.log(
    st.running
      ? `  ${c.green("+")} running right now`
      : `  ${c.gold("-")} installed but NOT running — it'll start at your next login`,
  );
  const tail = serviceLogTail();
  if (tail) console.log(`\n${dim("recent service log:")}\n${dim(tail)}`);
}

// ────────────────────────────────────────────────────────────────── main ──

const [, , cmd, ...rest] = process.argv;
await maybeFirstRun(cmd);
switch (cmd) {
  case "welcome":
    await welcome();
    break;
  case "setup":
    await setup();
    break;
  case "onboard":
    await onboard();
    break;
  case "start":
    await start();
    break;
  case "doctor":
    await doctor();
    break;
  case "status":
    await status();
    break;
  case "strategy":
    await strategyCmd(rest[0], rest[1]);
    break;
  case "selftest":
    selftest();
    break;
  case "service":
    await serviceCmd(rest[0]);
    break;
  case "kill":
    await kill();
    break;
  case "wallets":
    await wallets();
    break;
  case "recover":
  case "withdraw":
    await recover(rest);
    break;
  case "update":
  case "upgrade":
    await update();
    break;
  case "version":
  case "--version":
  case "-v":
    version();
    break;
  default:
    await banner("autonomous trading agents for Solana");
    console.log(`${dim("  install: npm install -g warden · your data: ~/.warden")}

  ${bold("warden setup")}          check your rig — node, npm, PATH (with fixes)
  ${bold("warden onboard")}        set it up (RPC, strategy, basket — paper mode first)
  ${bold("warden start")}          open the dashboard (localhost:3100) + start the worker
  ${bold("warden doctor")}         rig check — node/RPC/Jupiter/prices/grant/live flag/db
  ${bold("warden status")}         what the agent's up to — wallet, balances, paper/LIVE, trades, equity
  ${bold("warden strategy new")}   write your own in ~/.warden/strategies
  ${bold("warden strategy list")}  builtins + your strategies
  ${bold("warden selftest")}       run one policy-legal no-op through the whole pipeline
  ${bold("warden service")}        start on login, survive reboots (install/uninstall/status)
  ${bold("warden kill")}           stop everything (kill switch)
  ${bold("warden wallets")}        every wallet on this machine + what it holds
  ${bold("warden recover")}        export the agent key, or sweep its funds (export | sweep <addr>)
  ${bold("warden update")}         stop, upgrade to latest, no EBUSY
  ${bold("warden version")}        which build is this (-v)
  ${bold("warden welcome")}        replay the intro

  ${c.gold(c.arrow)} ${dim("your keys · loss bounded by what you fund · every swap simulated first · paper by default")}
`);
}
