import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { connectionKey, mergeSettings, strategyKey, telegramKey } from "./settings";
import { SETTINGS_DEFAULTS } from "../../packages/core/src/index";

describe("mergeSettings — file > env > default", () => {
  it("defaults hold with nothing set", () => {
    const c = mergeSettings({}, {});
    assert.equal(c.strategy, "steady-basket");
    assert.equal(c.swapVenue, "jupiter");
    assert.equal(c.slippageBps, 100);
    assert.equal(c.perfFeeBps, 1000);
    assert.equal(c.tickSeconds, 60);
    assert.deepEqual(c.basketSymbols, ["SOL"]);
    assert.equal(c.rpcMainnet, undefined);
    assert.equal(c.anthropicApiKey, undefined);
    // LIVE TRADING IS OFF unless the owner turns it on, and paper is the default.
    assert.equal(c.liveTradingEnabled, false);
    assert.equal(c.paperTradingEnabled, true);
  });

  it("env fills what the file leaves empty", () => {
    const c = mergeSettings({}, {
      WARDEN_RPC_MAINNET: "https://rpc.example",
      ANTHROPIC_API_KEY: "sk-env",
      WARDEN_STRATEGY: "weekend-gap",
    });
    assert.equal(c.rpcMainnet, "https://rpc.example");
    assert.equal(c.anthropicApiKey, "sk-env");
    assert.equal(c.strategy, "weekend-gap");
  });

  it("the settings file (web UI) beats env", () => {
    const c = mergeSettings(
      { rpcMainnet: "https://from-ui.example", anthropicApiKey: "sk-ui", strategy: "llm-strategist" },
      { WARDEN_RPC_MAINNET: "https://from-env.example", ANTHROPIC_API_KEY: "sk-env", WARDEN_STRATEGY: "weekend-gap" },
    );
    assert.equal(c.rpcMainnet, "https://from-ui.example");
    assert.equal(c.anthropicApiKey, "sk-ui");
    assert.equal(c.strategy, "llm-strategist");
  });

  it("empty strings in the file do NOT shadow env — blank means unset", () => {
    const c = mergeSettings({ rpcMainnet: "  " }, { WARDEN_RPC_MAINNET: "https://env.example" });
    assert.equal(c.rpcMainnet, "https://env.example");
  });

  it("custom strategy names pass through; builtins resolve directly", () => {
    assert.equal(mergeSettings({ strategy: "my-momentum-bot" }, {}).strategy, "my-momentum-bot");
    assert.equal(mergeSettings({ strategy: "weekend-gap" }, {}).strategy, "weekend-gap");
  });

  it("junk is clamped to defaults, never trusted", () => {
    const c = mergeSettings(
      {
        strategy: "not a token!!" as never,
        swapVenue: "cex" as never,
        slippageBps: 99_999,
        tickSeconds: 1,
        basketSymbols: ["JUP", "DOGE", 42 as never],
      },
      {},
    );
    assert.equal(c.strategy, "steady-basket");
    assert.equal(c.swapVenue, "jupiter");
    assert.equal(c.slippageBps, 100);
    assert.equal(c.tickSeconds, 60);
    assert.deepEqual(c.basketSymbols, ["JUP"]); // unknown symbols dropped, known kept
  });

  it("live trading is strictly opt-in: only an explicit true turns it on", () => {
    assert.equal(mergeSettings({}, {}).liveTradingEnabled, false);
    assert.equal(mergeSettings({ liveTradingEnabled: true }, {}).liveTradingEnabled, true);
    assert.equal(mergeSettings({}, { WARDEN_LIVE_TRADING: "1" }).liveTradingEnabled, true);
    // Junk in the file must NOT enable it, and the file beats a stray env var.
    assert.equal(mergeSettings({ liveTradingEnabled: "yes" as never }, {}).liveTradingEnabled, false);
    assert.equal(mergeSettings({ liveTradingEnabled: false }, { WARDEN_LIVE_TRADING: "1" }).liveTradingEnabled, false);
  });

  it("owner tokens are validated as base58 mints and de-duplicated CASE-SENSITIVELY", () => {
    const mint = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
    const c = mergeSettings(
      {
        customTokens: [
          { symbol: "OK", address: mint, decimals: 5 },
          { symbol: "DUP", address: mint, decimals: 5 },
          { symbol: "EVM", address: "0x" + "ab".repeat(20), decimals: 18 },
          { symbol: "BAD", address: "short", decimals: 6 },
        ],
      },
      {},
    );
    assert.deepEqual(c.customTokens.map((t) => t.symbol), ["OK"]);
  });

  it("all unknown basket symbols fall back to the default basket", () => {
    const c = mergeSettings({ basketSymbols: ["DOGE", "SHIB"] }, {});
    assert.deepEqual(c.basketSymbols, ["SOL"]);
  });

  it("telegram fields resolve with sane defaults and validation", () => {
    const def = mergeSettings({}, {});
    assert.equal(def.telegramBotToken, undefined);
    assert.equal(def.telegramEnabled, false);
    assert.equal(def.telegramControlEnabled, true);
    assert.deepEqual(def.telegramAllowlist, []);
    assert.equal(def.telegramMaxActionUsdg, 25);

    const set = mergeSettings(
      {
        telegramBotToken: "123:abc",
        telegramEnabled: true,
        telegramControlEnabled: false,
        telegramAllowlist: [111, 222, "junk" as never, 333],
        telegramMaxActionUsdg: 40,
      },
      {},
    );
    assert.equal(set.telegramBotToken, "123:abc");
    assert.equal(set.telegramEnabled, true);
    assert.equal(set.telegramControlEnabled, false);
    assert.deepEqual(set.telegramAllowlist, [111, 222, 333]); // non-numbers dropped
    assert.equal(set.telegramMaxActionUsdg, 40);
  });

  it("telegram env fallbacks (enabled flag, comma allowlist)", () => {
    const c = mergeSettings(
      {},
      {
        WARDEN_TELEGRAM_BOT_TOKEN: "999:xyz",
        WARDEN_TELEGRAM_ENABLED: "true",
        WARDEN_TELEGRAM_ALLOWLIST: "5, 6 ,7",
      },
    );
    assert.equal(c.telegramBotToken, "999:xyz");
    assert.equal(c.telegramEnabled, true);
    assert.deepEqual(c.telegramAllowlist, [5, 6, 7]);
  });

  it("transfer/notify/digest fields: safe defaults, file + env resolution, hour clamp", () => {
    const def = mergeSettings({}, {});
    assert.equal(def.telegramTransferEnabled, false); // transfers are OPT-IN
    assert.equal(def.telegramTransferDailyUsdg, 100);
    assert.equal(def.telegramNotifyEnabled, true);
    assert.equal(def.telegramDigestHour, 18);

    const set = mergeSettings(
      { telegramTransferEnabled: true, telegramTransferDailyUsdg: 250, telegramNotifyEnabled: false, telegramDigestHour: 9 },
      {},
    );
    assert.equal(set.telegramTransferEnabled, true);
    assert.equal(set.telegramTransferDailyUsdg, 250);
    assert.equal(set.telegramNotifyEnabled, false);
    assert.equal(set.telegramDigestHour, 9);

    // Out-of-range digest hour falls back to the default.
    assert.equal(mergeSettings({ telegramDigestHour: 99 }, {}).telegramDigestHour, 18);
    // Env fallbacks work.
    const env = mergeSettings({}, { WARDEN_TELEGRAM_TRANSFER: "1", WARDEN_TELEGRAM_DIGEST_HOUR: "7" });
    assert.equal(env.telegramTransferEnabled, true);
    assert.equal(env.telegramDigestHour, 7);
  });
});

describe("change fingerprints", () => {
  it("connection key moves only on connection fields", () => {
    const a = mergeSettings({}, {});
    const b = mergeSettings({ rpcMainnet: "https://x" }, {});
    const cSame = mergeSettings({ slippageBps: 250 }, {});
    assert.notEqual(connectionKey(a), connectionKey(b));
    assert.equal(connectionKey(a), connectionKey(cSame));
    // Flipping live trading must re-arm the executor, or the switch would do nothing.
    const live = mergeSettings({ liveTradingEnabled: true }, {});
    assert.notEqual(connectionKey(a), connectionKey(live));
  });

  it("strategy key moves on strategy fields and on key rotation", () => {
    const a = mergeSettings({}, {});
    const b = mergeSettings({ strategy: "weekend-gap" }, {});
    assert.notEqual(strategyKey(a), strategyKey(b));

    const k1 = mergeSettings({ anthropicApiKey: "sk-1" }, {});
    const k2 = mergeSettings({ anthropicApiKey: "sk-2" }, {});
    assert.notEqual(strategyKey(k1), strategyKey(k2)); // rotated key = rebuilt driver
    assert.notEqual(strategyKey(a), strategyKey(k1)); // gaining a key = rebuild
  });

  it("telegram key moves on token, enable, allowlist — not on unrelated fields", () => {
    const a = mergeSettings({ telegramBotToken: "t", telegramEnabled: true, telegramAllowlist: [1] }, {});
    const tokenChanged = mergeSettings({ telegramBotToken: "t2", telegramEnabled: true, telegramAllowlist: [1] }, {});
    const allowChanged = mergeSettings({ telegramBotToken: "t", telegramEnabled: true, telegramAllowlist: [1, 2] }, {});
    const disabled = mergeSettings({ telegramBotToken: "t", telegramEnabled: false, telegramAllowlist: [1] }, {});
    const unrelated = mergeSettings({ telegramBotToken: "t", telegramEnabled: true, telegramAllowlist: [1], slippageBps: 300 }, {});
    assert.notEqual(telegramKey(a), telegramKey(tokenChanged));
    assert.notEqual(telegramKey(a), telegramKey(allowChanged));
    assert.notEqual(telegramKey(a), telegramKey(disabled));
    assert.equal(telegramKey(a), telegramKey(unrelated));
  });
});

/**
 * The basket may name an owner-added token. Filtering selections against the
 * shipped registry alone silently dropped every memecoin here — so a strategy
 * never received it as a leg no matter what the owner selected, and nothing
 * anywhere said why. Resolution order matters: customTokens must be parsed
 * before the basket that is allowed to reference them.
 */
describe("mergeSettings — the basket can name an owner-added token", () => {
  const CATE = { symbol: "CATE", address: "Cate1111111111111111111111111111111111111111", decimals: 9 };

  it("keeps a selected custom symbol instead of dropping it", () => {
    const c = mergeSettings({ basketSymbols: ["SOL", "CATE"], customTokens: [CATE] }, {});
    assert.deepEqual(c.basketSymbols, ["SOL", "CATE"]);
  });

  it("still drops a symbol that resolves to nothing at all", () => {
    const c = mergeSettings({ basketSymbols: ["SOL", "NOPE"], customTokens: [CATE] }, {});
    assert.deepEqual(c.basketSymbols, ["SOL"]);
  });

  it("drops a custom symbol once its token is removed from settings", () => {
    const c = mergeSettings({ basketSymbols: ["SOL", "CATE"], customTokens: [] }, {});
    assert.deepEqual(c.basketSymbols, ["SOL"]);
  });

  it("a malformed custom token doesn't make its symbol selectable", () => {
    const bad = { symbol: "CATE", address: "0x123", decimals: 18 };
    const c = mergeSettings({ basketSymbols: ["SOL", "CATE"], customTokens: [bad] }, {});
    assert.deepEqual(c.basketSymbols, ["SOL"]);
  });

  it("falls back to the default basket when nothing selected survives", () => {
    const c = mergeSettings({ basketSymbols: ["NOPE"] }, {});
    assert.deepEqual(c.basketSymbols, [...SETTINGS_DEFAULTS.basketSymbols]);
  });
});
