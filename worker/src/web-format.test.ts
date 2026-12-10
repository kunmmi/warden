import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CASH, STOCK_TOKENS } from "../../packages/core/src/index";
import {
  decimalsBySymbol,
  fmtQty,
  fmtUsdPrice,
  formatRaw,
  lamportsToSol,
  parseRaw,
  rawToNumber,
  shortAddr,
  tokenBook,
  usdcToNumber,
} from "../../web/src/lib/format";

describe("web format helpers", () => {
  it("formats raw units with the token's OWN decimals, exactly", () => {
    assert.equal(formatRaw(1_500_000n, 6), "1.5");
    assert.equal(formatRaw(1_000_000_000n, 9), "1");
    assert.equal(formatRaw(123_456n, 5), "1.23456"); // BONK (5dp)
    assert.equal(formatRaw(1n, 9), "0.000000001");
    assert.equal(formatRaw(-2_500_000n, 6), "-2.5");
    assert.equal(formatRaw(42n, 0), "42");
  });

  it("never assumes 18 decimals", () => {
    // 1 USDC raw must not read as 1e-12
    assert.equal(usdcToNumber("1000000"), 1);
    assert.equal(lamportsToSol("2500000000"), 2.5);
    assert.equal(rawToNumber("100000", 5), 1); // 1 BONK
  });

  it("parses raw strings strictly", () => {
    assert.equal(parseRaw("123"), 123n);
    assert.equal(parseRaw("-5"), -5n);
    assert.equal(parseRaw("1.5"), null);
    assert.equal(parseRaw("paper fill: +1 SOL"), null);
    assert.equal(parseRaw(undefined), null);
    assert.equal(rawToNumber("nope", 6), 0);
    assert.equal(rawToNumber(null, 6), 0);
  });

  it("shortens addresses first4…last4 without touching case", () => {
    const a = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
    assert.equal(shortAddr(a), "DezX…B263");
    assert.equal(shortAddr("abc"), "abc");
  });

  it("builds a mint → symbol/decimals book from cash, registry and custom tokens", () => {
    const custom = [{ symbol: "FOO", address: "FooMint1111111111111111111111111111111111111", decimals: 7 }];
    const book = tokenBook(custom);
    assert.deepEqual(book.get(CASH.USDC), { symbol: "USDC", decimals: 6 });
    const bonk = STOCK_TOKENS.find((t) => t.symbol === "BONK")!;
    assert.deepEqual(book.get(bonk.address), { symbol: "BONK", decimals: 5 });
    assert.deepEqual(book.get(custom[0]!.address), { symbol: "FOO", decimals: 7 });
    // a custom token can't shadow a registry mint
    const shadow = tokenBook([{ symbol: "EVIL", address: bonk.address, decimals: 18 }]);
    assert.equal(shadow.get(bonk.address)!.symbol, "BONK");
  });

  it("maps symbols to decimals", () => {
    const m = decimalsBySymbol([{ symbol: "FOO", address: "x", decimals: 3 }]);
    assert.equal(m.get("SOL"), 9);
    assert.equal(m.get("JUP"), 6);
    assert.equal(m.get("FOO"), 3);
  });

  it("formats sub-cent prices without collapsing them to 0.00", () => {
    assert.equal(fmtUsdPrice(null), "—");
    assert.equal(fmtUsdPrice(1234.5), "1,235");
    assert.equal(fmtUsdPrice(23.456), "23.46");
    assert.equal(fmtUsdPrice(0.0123456), "0.0123");
    assert.equal(fmtUsdPrice(0.000003345), "0.000003345");
  });

  it("formats quantities", () => {
    assert.equal(fmtQty(12345.678), "12,346");
    assert.equal(fmtQty(1.23456), "1.2346");
    assert.equal(fmtQty(0.000123456), "0.0001235");
  });
});
