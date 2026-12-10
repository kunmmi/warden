/**
 * Settings API — the web UI's write path to ~/.warden/settings.json, which the
 * worker re-reads every tick.
 *
 * Secrets NEVER travel back to the browser: GET returns { set, hint } for
 * key fields (hint = last 4 chars). On PUT, a secret field that is absent or
 * undefined means "keep what's stored"; empty string means "clear"; any other
 * string replaces it. Non-secret fields: null/empty clears back to default.
 */

import { chmod, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { NextResponse } from "next/server";
import { homePaths, wardenHome } from "@/lib/home";
import { LIVE_CONFIRM_PHRASE, isLiveConfirm } from "@/lib/live-confirm";
import {
  LLM_PROVIDER_IDS,
  LLM_PROVIDERS,
  SECRET_SETTING_KEYS,
  SETTINGS_DEFAULTS,
  type SecretSettingKey,
  STOCK_TOKENS,
  isValidCustomToken,
  type LlmProviderInfo,
  type WardenSettings,
} from "@warden/core";

export const dynamic = "force-dynamic";

const DATA_DIR = wardenHome();
const SETTINGS_FILE = homePaths.settings();

export interface SecretView {
  set: boolean;
  hint: string | null;
}

/** Every secret setting, masked: { set, hint } only — the value never leaves the server. */
export type SecretViews = Record<SecretSettingKey, SecretView>;

export type SettingsView = SecretViews & {
  // everything else, verbatim (undefined = using env/default)
  values: Omit<WardenSettings, SecretSettingKey>;
  defaults: typeof SETTINGS_DEFAULTS;
  knownSymbols: string[];
  strategies: { builtin: string[]; custom: string[] };
  /** The AI providers the brain can run on — powers the Settings picker. */
  llmProviders: LlmProviderInfo[];
};

const STRATEGIES_DIR = homePaths.strategies();
// Builtin strategies, free and selectable. Mirrors worker/src/strategies/registry.ts.
const BUILTIN_STRATEGIES = ["steady-basket", "weekend-gap", "llm-strategist", "trencher", "even-keel", "dip-hunter"];

async function listCustomStrategies(): Promise<string[]> {
  try {
    const files = await readdir(STRATEGIES_DIR);
    return files
      .filter((f) => /\.(ts|mts|mjs|js)$/.test(f) && !f.startsWith("."))
      .map((f) => f.replace(/\.(ts|mts|mjs|js)$/, ""))
      .filter((name) => /^[A-Za-z0-9_-]{1,64}$/.test(name))
      .sort();
  } catch {
    return [];
  }
}

async function readStored(): Promise<WardenSettings> {
  try {
    // BOM-strip: hand-edited or PowerShell-written files may carry a UTF-8 BOM.
    return JSON.parse((await readFile(SETTINGS_FILE, "utf8")).replace(/^﻿/, "")) as WardenSettings;
  } catch {
    return {};
  }
}

function mask(value: string | undefined): SecretView {
  if (!value) return { set: false, hint: null };
  return { set: true, hint: value.length > 4 ? value.slice(-4) : "••••" };
}

/** ASCII sentinel that cannot appear in a real URL path — encoding-robust
 * (a unicode marker can get mangled across clients and defeat the keep-guard). */
const REDACT_MARK = "[key hidden]";
/**
 * RPC URLs routinely embed an API key (Helius: ?api-key=…; QuickNode/Alchemy:
 * the key in the path). Never return them verbatim — show scheme+host so the
 * user recognizes the provider, hide the rest behind the sentinel. The PUT
 * handler treats an incoming value carrying the sentinel as "keep", so this
 * round-trips safely (and the UI shows it as a placeholder, not an editable value).
 */
function redactUrl(u: unknown): string | undefined {
  if (typeof u !== "string" || u === "") return u as undefined;
  try {
    const url = new URL(u);
    return `${url.protocol}//${url.host}/${REDACT_MARK}`;
  } catch {
    return REDACT_MARK;
  }
}

export async function GET() {
  const stored = await readStored();
  // Peel every secret off the stored object (SECRET_SETTING_KEYS is the single
  // source of truth) — only { set, hint } for each goes back to the browser.
  const values: Record<string, unknown> = { ...stored };
  const masks = {} as SecretViews;
  for (const key of SECRET_SETTING_KEYS) {
    masks[key] = mask(stored[key]);
    delete values[key];
  }
  // These URL fields can embed API keys — redact before they leave the server.
  const safeValues = {
    ...(values as SettingsView["values"]),
    rpcMainnet: redactUrl(stored.rpcMainnet),
    rpcDevnet: redactUrl(stored.rpcDevnet),
    telegramTranscribeBase: redactUrl(stored.telegramTranscribeBase),
  };
  const view: SettingsView = {
    ...masks,
    values: safeValues,
    defaults: SETTINGS_DEFAULTS,
    knownSymbols: STOCK_TOKENS.map((t) => t.symbol),
    strategies: { builtin: BUILTIN_STRATEGIES, custom: await listCustomStrategies() },
    llmProviders: LLM_PROVIDERS,
  };
  return NextResponse.json(view);
}

const KNOWN_SYMBOLS = new Set(STOCK_TOKENS.map((t) => t.symbol));
const URL_FIELDS = ["rpcMainnet", "rpcDevnet"] as const;
const NUM_FIELDS: Record<string, [number, number]> = {
  slippageBps: [1, 5_000],
  // Micro-lamports per compute unit. 0 = let Jupiter pick. The cap stops a typo
  // from turning every swap into an expensive one.
  priorityFeeMicroLamports: [0, 10_000_000],
  // Refuse a swap whose quoted price impact exceeds this.
  maxPriceImpactBps: [1, 5_000],
  perfFeeBps: [0, 5_000],
  tickSeconds: [15, 3_600],
  buyPerTickUsdg: [1, 100_000],
  idleFloorUsdg: [0, 1_000_000],
  gapEnterBudgetUsdg: [1, 1_000_000],
  paperStartUsdg: [1, 10_000_000],
  llmIntervalMin: [1, 1_440],
  llmMaxActionUsdg: [1, 100_000],
  telegramMaxActionUsdg: [1, 100_000],
  telegramTransferDailyUsdg: [1, 1_000_000],
  telegramDigestHour: [0, 23],
  telegramNotifyEveryMin: [0, 1440],
  telegramAgentMaxSteps: [1, 60],
  // Manipulation guards for DEX-priced tokens. The floor may be lowered to 0,
  // but that is the owner explicitly accepting a price anyone can push.
  minPoolLiquidityUsdg: [0, 100_000_000],
  maxPriceDivergenceBps: [10, 10_000],
  // Scout ceilings. 0 is a meaningful floor — it's the off switch for the
  // budget independently of the enable flag, so both have to allow it.
  discoveryIntervalMin: [1, 1440],
  scoutBudgetUsdg: [0, 1_000_000],
  scoutPerTokenUsdg: [0, 1_000_000],
};
const BOOL_FIELDS = [
  "paperTradingEnabled",
  "telegramEnabled",
  "telegramControlEnabled",
  "telegramTransferEnabled",
  "telegramNotifyEnabled",
  "telegramPcControlEnabled",
  "telegramAgentEnabled",
  "telegramAgentAutoShell",
  "scoutEnabled",
  "discoveryEnabled",
] as const;
/** Telegram PC string-array allowlists: (field, per-entry maxLen). */
const STR_ARRAY_FIELDS: Record<string, number> = {
  telegramCapabilities: 24,
  telegramShellAllowlist: 200,
  telegramAppAllowlist: 128,
};

export async function PUT(req: Request) {
  let body: Partial<Record<keyof WardenSettings, unknown>>;
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ errors: ["body is not JSON"] }, { status: 400 });
  }

  const errors: string[] = [];
  const stored = await readStored();
  const next: WardenSettings = { ...stored };

  const setOrClear = <K extends keyof WardenSettings>(key: K, value: WardenSettings[K] | undefined) => {
    if (value === undefined) delete next[key];
    else next[key] = value;
  };

  // ── secrets: absent = keep, "" = clear, string = replace ────────────────
  for (const key of SECRET_SETTING_KEYS) {
    if (!(key in body) || body[key] === undefined) continue;
    const v = body[key];
    if (v === "" || v === null) setOrClear(key, undefined);
    else if (typeof v === "string" && v.trim().length >= 8) setOrClear(key, v.trim());
    else errors.push(`${key}: too short to be a real key`);
  }

  // ── URLs ────────────────────────────────────────────────────────────────
  for (const key of URL_FIELDS) {
    if (!(key in body)) continue;
    const v = body[key];
    // GET redacts credential-carrying URLs behind a sentinel; if that echoes
    // back, keep the stored one — never overwrite a real URL with its redacted
    // display form.
    if (typeof v === "string" && v.includes(REDACT_MARK)) continue;
    if (v === "" || v === null || v === undefined) {
      setOrClear(key, undefined);
    } else if (typeof v === "string" && /^https?:\/\/.+/.test(v.trim())) {
      setOrClear(key, v.trim());
    } else {
      errors.push(`${key}: must be an http(s) URL`);
    }
  }

  // ── numbers ─────────────────────────────────────────────────────────────
  for (const [key, [min, max]] of Object.entries(NUM_FIELDS)) {
    const k = key as keyof WardenSettings;
    if (!(k in body)) continue;
    const v = body[k];
    if (v === "" || v === null || v === undefined) {
      setOrClear(k, undefined);
    } else {
      const n = typeof v === "number" ? v : Number(v);
      if (Number.isFinite(n) && n >= min && n <= max) setOrClear(k, n as never);
      else errors.push(`${key}: must be a number between ${min} and ${max}`);
    }
  }

  // ── owner-added tokens (memecoins) ──────────────────────────────────────
  // Validated on the way in AND again in the worker's resolver — this endpoint
  // is the only thing between a webpage and the agent's token set, and an
  // address here eventually reaches a policy allowlist. Malformed entries are
  // REJECTED with an error rather than silently dropped, so a typo'd address is
  // visible instead of quietly ignored.
  if ("customTokens" in body) {
    const v = body.customTokens;
    if (v === "" || v === null || v === undefined) {
      setOrClear("customTokens", undefined);
    } else if (!Array.isArray(v)) {
      errors.push("customTokens: must be a list");
    } else if (v.length > 50) {
      errors.push("customTokens: at most 50 tokens (each costs a price lookup every tick)");
    } else {
      const clean: { symbol: string; address: string; decimals: number }[] = [];
      const seen = new Set<string>();
      for (const [i, raw] of v.entries()) {
        if (!isValidCustomToken(raw)) {
          errors.push(`customTokens[${i}]: needs a symbol, a base58 mint address and decimals (0–18)`);
          continue;
        }
        // Base58 is case-sensitive: compare exactly, never fold case.
        const key = raw.address;
        if (seen.has(key)) {
          errors.push(`customTokens[${i}]: duplicate address ${raw.address}`);
          continue;
        }
        seen.add(key);
        clean.push({ symbol: raw.symbol, address: raw.address, decimals: raw.decimals });
      }
      if (!errors.length) setOrClear("customTokens", clean);
    }
  }

  // ── enums ───────────────────────────────────────────────────────────────
  if ("strategy" in body) {
    const v = body.strategy;
    if (v === "" || v === null || v === undefined) {
      setOrClear("strategy", undefined);
    } else if (typeof v === "string" && BUILTIN_STRATEGIES.includes(v)) {
      setOrClear("strategy", v as WardenSettings["strategy"]);
    } else if (typeof v === "string" && (await listCustomStrategies()).includes(v)) {
      setOrClear("strategy", v as WardenSettings["strategy"]);
    } else {
      errors.push(`strategy: not a builtin and no strategies/${String(v)}.ts file exists`);
    }
  }
  if ("swapVenue" in body) {
    const v = body.swapVenue;
    if (v === "" || v === null || v === undefined) setOrClear("swapVenue", undefined);
    else if (v === "jupiter") setOrClear("swapVenue", v as WardenSettings["swapVenue"]);
    else errors.push("swapVenue: unknown venue");
  }

  // ── strings with light validation ──────────────────────────────────────
  if ("llmModel" in body) {
    const v = body.llmModel;
    if (v === "" || v === null || v === undefined) setOrClear("llmModel", undefined);
    else if (typeof v === "string" && /^[a-z0-9.-]{3,64}$/.test(v.trim()))
      setOrClear("llmModel", v.trim());
    else errors.push("llmModel: must be a model id like claude-opus-4-8");
  }
  // Groq model — the settings-page model field writes this when Groq is the
  // selected provider, so it must be persisted here (else the change is dropped).
  if ("groqModel" in body) {
    const v = body.groqModel;
    if (v === "" || v === null || v === undefined) setOrClear("groqModel", undefined);
    else if (typeof v === "string" && /^[a-z0-9.-]{3,64}$/.test(v.trim()))
      setOrClear("groqModel", v.trim());
    else errors.push("groqModel: must be a model id like llama-3.3-70b-versatile");
  }
  // AI provider selection — an id from the catalog (or "custom"), blank = legacy auto.
  if ("llmProvider" in body) {
    const v = body.llmProvider;
    if (v === "" || v === null || v === undefined) setOrClear("llmProvider", undefined);
    else if (typeof v === "string" && LLM_PROVIDER_IDS.includes(v)) setOrClear("llmProvider", v);
    else errors.push(`llmProvider: must be one of ${LLM_PROVIDER_IDS.join(", ")}`);
  }
  // Custom provider base URL — an OpenAI-compatible endpoint. Not credential-bearing
  // (the key rides the Authorization header), so it's shown/edited in the clear.
  if ("llmBaseUrl" in body) {
    const v = body.llmBaseUrl;
    if (v === "" || v === null || v === undefined) setOrClear("llmBaseUrl", undefined);
    else if (typeof v === "string" && /^https?:\/\/.+/.test(v.trim())) setOrClear("llmBaseUrl", v.trim());
    else errors.push("llmBaseUrl: must be an http(s) URL");
  }
  // Model id for the selected provider — looser than llmModel: vendor ids carry
  // slashes and uppercase (e.g. meta-llama/Llama-3.3-70B-Instruct-Turbo).
  if ("llmProviderModel" in body) {
    const v = body.llmProviderModel;
    if (v === "" || v === null || v === undefined) setOrClear("llmProviderModel", undefined);
    else if (typeof v === "string" && /^[A-Za-z0-9._/:-]{2,96}$/.test(v.trim())) setOrClear("llmProviderModel", v.trim());
    else errors.push("llmProviderModel: must be a model id (letters, digits, . _ / : -)");
  }
  // PC files root — an absolute path (or blank to disable file ops).
  if ("telegramFilesRoot" in body) {
    const v = body.telegramFilesRoot;
    if (v === "" || v === null || v === undefined) setOrClear("telegramFilesRoot", undefined);
    else if (typeof v === "string" && v.trim().length <= 400) setOrClear("telegramFilesRoot", v.trim());
    else errors.push("telegramFilesRoot: must be a path");
  }
  if ("telegramTranscribeBase" in body) {
    const v = body.telegramTranscribeBase;
    if (typeof v === "string" && v.includes(REDACT_MARK)) {
      /* redacted echo — keep the stored value */
    } else if (v === "" || v === null || v === undefined) setOrClear("telegramTranscribeBase", undefined);
    else if (typeof v === "string" && /^https?:\/\/.+/.test(v.trim())) setOrClear("telegramTranscribeBase", v.trim());
    else errors.push("telegramTranscribeBase: must be an http(s) URL");
  }

  // ── booleans (telegram toggles) ─────────────────────────────────────────
  for (const key of BOOL_FIELDS) {
    if (!(key in body)) continue;
    const v = body[key];
    if (v === null || v === undefined) setOrClear(key, undefined);
    else if (typeof v === "boolean") setOrClear(key, v as never);
    else errors.push(`${key}: must be true or false`);
  }

  // ── LIVE TRADING: the master switch ────────────────────────────────────
  // The one setting that lets the worker sign real swaps. Turning it OFF is
  // always allowed and needs nothing. Turning it ON must be deliberate, so the
  // request has to carry the typed phrase — a stray PUT, a script, or a page
  // that merely echoes settings back cannot flip it. Enforced HERE, not just in
  // the UI, because this endpoint is the only thing between a webpage and it.
  if ("liveTradingEnabled" in body) {
    const v = body.liveTradingEnabled;
    if (v === null || v === undefined || v === false) {
      setOrClear("liveTradingEnabled", v === false ? false : undefined);
    } else if (v === true) {
      const confirm = (body as { liveTradingConfirm?: unknown }).liveTradingConfirm;
      if (stored.liveTradingEnabled === true) {
        /* already on — nothing is being newly enabled */
      } else if (isLiveConfirm(confirm)) {
        setOrClear("liveTradingEnabled", true);
      } else {
        errors.push(`liveTradingEnabled: turning live trading on requires typing "${LIVE_CONFIRM_PHRASE}"`);
      }
    } else {
      errors.push("liveTradingEnabled: must be true or false");
    }
  }

  // ── telegram allowlist (numeric chat IDs) ───────────────────────────────
  if ("telegramAllowlist" in body) {
    const v = body.telegramAllowlist;
    if (v === null || v === undefined) {
      setOrClear("telegramAllowlist", undefined);
    } else if (Array.isArray(v)) {
      const ids = v.map((x) => (typeof x === "number" ? x : Number(x)));
      if (ids.some((n) => !Number.isFinite(n) || !Number.isInteger(n))) {
        errors.push("telegramAllowlist: chat IDs must be integers");
      } else if (ids.length > 50) {
        errors.push("telegramAllowlist: at most 50 chat IDs");
      } else {
        setOrClear("telegramAllowlist", ids as never);
      }
    } else {
      errors.push("telegramAllowlist: must be an array of chat IDs");
    }
  }

  // ── telegram PC string allowlists (capabilities / shell / app) ──────────
  for (const [key, maxLen] of Object.entries(STR_ARRAY_FIELDS)) {
    const k = key as keyof WardenSettings;
    if (!(k in body)) continue;
    const v = body[k];
    if (v === null || v === undefined) {
      setOrClear(k, undefined);
    } else if (Array.isArray(v)) {
      const items = v.map((x) => (typeof x === "string" ? x.trim() : "")).filter((s) => s !== "");
      if (items.some((s) => s.length > maxLen)) errors.push(`${key}: each entry must be ≤ ${maxLen} chars`);
      else if (items.length > 50) errors.push(`${key}: at most 50 entries`);
      else setOrClear(k, items as never);
    } else {
      errors.push(`${key}: must be an array of strings`);
    }
  }

  // ── basket symbols ──────────────────────────────────────────────────────
  if ("basketSymbols" in body) {
    const v = body.basketSymbols;
    if (v === null || v === undefined || (Array.isArray(v) && v.length === 0)) {
      setOrClear("basketSymbols", undefined);
    } else if (Array.isArray(v)) {
      // Owner-added tokens are selectable too — a memecoin you added and can't
      // put in the basket is a memecoin nothing will ever trade. Validate
      // against the registry PLUS whatever customTokens this same request is
      // saving (or, absent that, what's already stored), so adding a token and
      // selecting it in one save works.
      const custom = ("customTokens" in body ? body.customTokens : stored.customTokens) ?? [];
      const customSymbols = Array.isArray(custom)
        ? custom.filter(isValidCustomToken).map((t) => t.symbol)
        : [];
      const selectable = new Set([...KNOWN_SYMBOLS, ...customSymbols]);
      const bad = v.filter((s) => typeof s !== "string" || !selectable.has(s));
      if (bad.length > 0) errors.push(`basketSymbols: unknown symbols ${bad.join(", ")}`);
      else if (v.length > 10) errors.push("basketSymbols: at most 10 legs");
      else setOrClear("basketSymbols", v as string[]);
    } else {
      errors.push("basketSymbols: must be an array of symbols");
    }
  }

  if (errors.length > 0) return NextResponse.json({ errors }, { status: 400 });

  await mkdir(DATA_DIR, { recursive: true });
  // settings.json holds plaintext API keys (Jupiter/Groq/Anthropic/Telegram/…) —
  // owner-only perms (0600), not the default world-readable 0644.
  await writeFile(SETTINGS_FILE, JSON.stringify(next, null, 2), { encoding: "utf8", mode: 0o600 });
  await chmod(SETTINGS_FILE, 0o600).catch(() => {});
  return NextResponse.json({ ok: true, appliesWithin: "one worker tick" });
}
