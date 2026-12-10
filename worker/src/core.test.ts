/**
 * packages/core — the Solana primitives everything else stands on: addresses,
 * the token registry, fixed-point prices, and the grant/wall definition.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CASH,
  CASH_DECIMALS,
  DEFAULT_BASKET_SYMBOLS,
  JUPITER,
  PRICE_DECIMALS,
  SOLANA_DEVNET,
  SOLANA_MAINNET,
  STOCK_TOKENS,
  buildWall,
  chainForId,
  explorerAddressUrl,
  explorerTxUrl,
  isSolanaAddress,
  priceFromNumber,
  priceToNumber,
  sellableAssets,
  usableExtraTokens,
  usableWithdrawalAddresses,
  usdgUnits,
} from "../../packages/core/src/index";

describe("isSolanaAddress", () => {
  it("accepts real mints, programs and wallets", () => {
    for (const a of [CASH.USDC, CASH.WSOL, JUPITER.programId, "11111111111111111111111111111111", ...STOCK_TOKENS.map((t) => t.address)]) {
      assert.equal(isSolanaAddress(a), true, a);
    }
  });

  it("refuses EVM addresses, truncations, and non-strings", () => {
    assert.equal(isSolanaAddress("0x" + "ab".repeat(20)), false);
    assert.equal(isSolanaAddress(CASH.USDC.slice(1)), CASH.USDC.length - 1 >= 32);
    assert.equal(isSolanaAddress("short"), false);
    assert.equal(isSolanaAddress(""), false);
    assert.equal(isSolanaAddress(null), false);
    assert.equal(isSolanaAddress(12345), false);
    assert.equal(isSolanaAddress(CASH.USDC + "x".repeat(10)), false);
  });

  it("refuses the characters base58 excludes (0, O, I, l)", () => {
    for (const c of ["0", "O", "I", "l"]) assert.equal(isSolanaAddress(CASH.USDC.replace(/^./, c)), false, c);
  });
});

describe("token registry", () => {
  it("every registry entry is a valid, unique mint with sane decimals", () => {
    const seen = new Set<string>();
    for (const t of STOCK_TOKENS) {
      assert.equal(isSolanaAddress(t.address), true, t.symbol);
      assert.equal(seen.has(t.address), false, `duplicate ${t.symbol}`);
      seen.add(t.address);
      assert.ok(Number.isInteger(t.decimals) && t.decimals >= 0 && t.decimals <= 12, t.symbol);
    }
    assert.equal(new Set(STOCK_TOKENS.map((t) => t.symbol)).size, STOCK_TOKENS.length);
  });

  it("cash is USDC at 6dp, so raw USDC units ARE the worker's USDG unit", () => {
    assert.equal(CASH_DECIMALS, 6);
    assert.equal(usdgUnits(25), 25_000_000n);
    assert.equal(usdgUnits(0.07), 70_000n); // no binary-float noise
  });

  it("SOL is registered under the wrapped-SOL mint at 9dp, and cash is not a tradeable registry token", () => {
    const sol = STOCK_TOKENS.find((t) => t.symbol === "SOL")!;
    assert.equal(sol.address, CASH.WSOL);
    assert.equal(sol.decimals, 9);
    assert.equal(STOCK_TOKENS.some((t) => t.address === CASH.USDC), false);
  });

  it("the default basket names only registry symbols", () => {
    for (const s of DEFAULT_BASKET_SYMBOLS) assert.ok(STOCK_TOKENS.some((t) => t.symbol === s), s);
  });
});

describe("fixed-point prices (12dp)", () => {
  it("round-trips ordinary and sub-cent prices", () => {
    for (const p of [107.51, 0.3347, 0.0000033, 1e-9, 12345.6789]) {
      const back = priceToNumber(priceFromNumber(p));
      assert.ok(Math.abs(back - p) <= p * 1e-6 + 1e-12, `${p} → ${back}`);
    }
  });

  it("does not collapse a BONK-class price the way 8dp would", () => {
    assert.ok(priceFromNumber(0.0000033) >= 3_000_000n, "seven significant figures survive");
    assert.equal(PRICE_DECIMALS, 12);
  });

  it("is safe on junk: zero, negative, NaN and Infinity all become 0n, never a throw", () => {
    for (const bad of [0, -1, Number.NaN, Infinity, -Infinity]) assert.equal(priceFromNumber(bad), 0n);
  });

  it("handles scientific-notation floats without BigInt blowing up", () => {
    assert.doesNotThrow(() => priceFromNumber(3.3e-7));
    // Absurdly large prices read as invalid (0n) rather than blowing up BigInt().
    assert.equal(priceFromNumber(1e21), 0n);
    assert.equal(priceFromNumber(1e12), 0n);
    assert.ok(priceFromNumber(9.99e11) > 0n);
  });
});

describe("clusters and explorer links", () => {
  it("anything that is not devnet is mainnet", () => {
    assert.equal(chainForId(SOLANA_DEVNET).testnet, true);
    assert.equal(chainForId(SOLANA_MAINNET).testnet, false);
    assert.equal(chainForId(56).id, SOLANA_MAINNET, "a stale BSC chain id must never select a testnet");
  });

  it("explorer links carry the cluster for devnet only", () => {
    assert.equal(explorerTxUrl(SOLANA_MAINNET, "SIG"), "https://solscan.io/tx/SIG");
    assert.equal(explorerTxUrl(SOLANA_DEVNET, "SIG"), "https://solscan.io/tx/SIG?cluster=devnet");
    assert.match(explorerAddressUrl(SOLANA_MAINNET, CASH.USDC), /\/account\//);
  });
});

describe("the wall (grant definition)", () => {
  const caps = { perTradeUsdg: 25, dailyUsdg: 100, expiryDays: 7, maxDrawdownPct: 10, maxOpsPerDay: 48 };
  const DEST = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";

  it("defaults CLOSED: no withdrawal addresses, no extra tokens", () => {
    const w = buildWall({ caps, nowSec: 1_000 });
    assert.deepEqual(w.withdrawalAddresses, []);
    assert.deepEqual(w.grantTokens, []);
    assert.equal(w.grantedAt, 1_000);
    assert.equal(w.expiresAt, 1_000 + 7 * 86_400);
  });

  it("keeps only well-formed, unique withdrawal addresses", () => {
    assert.deepEqual(usableWithdrawalAddresses([DEST, DEST, "0xabc", "", "junk"]), [DEST]);
    assert.deepEqual(buildWall({ caps, options: { withdrawalAddresses: [DEST, "nope"] } }).withdrawalAddresses, [DEST]);
  });

  it("keeps only valid, unique owner tokens that are not already built in", () => {
    const mint = "Cate1111111111111111111111111111111111111111";
    const t = { symbol: "CATE", address: mint, decimals: 6 };
    const builtin = { symbol: "SOLX", address: STOCK_TOKENS[0]!.address, decimals: 9 };
    const bad = { symbol: "BAD", address: "0xnope", decimals: 6 };
    assert.deepEqual(usableExtraTokens([t, t, builtin, bad]), [t]);
    assert.deepEqual(buildWall({ caps, options: { extraTokens: [t, builtin, bad] } }).grantTokens, [mint]);
  });

  it("sellableAssets is the built-in set plus the grant's extras — exact, case-sensitive", () => {
    const mint = "Cate1111111111111111111111111111111111111111";
    const s = sellableAssets({ grantTokens: [mint] });
    assert.equal(s.has(CASH.USDC), true);
    assert.equal(s.has(mint), true);
    assert.equal(s.has(mint.toLowerCase()), false);
    assert.equal(sellableAssets(null).has(mint), false);
  });
});
