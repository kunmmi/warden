/**
 * grant.json holds the ONLY copy of the agent wallet's secret key. These tests
 * pin the property that matters most about retiring it: the key is never lost.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { archiveGrant, grantArchiveDir, listRecoverableGrants, loadGrantFile } from "./grant";
import { generateAgentKeypair } from "./solana";

let home: string;
const prev = process.env.WARDEN_HOME;
const prevFile = process.env.WARDEN_GRANT_FILE;

const writeGrant = (k = generateAgentKeypair(), over: Record<string, unknown> = {}) => {
  writeFileSync(
    path.join(home, "grant.json"),
    JSON.stringify({ wallet: k.wallet, secretKey: k.secretKey, caps: {}, grantedAt: 100, expiresAt: 9e9, chainId: 101, ...over }),
  );
  return k;
};

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "warden-grant-"));
  process.env.WARDEN_HOME = home;
  delete process.env.WARDEN_GRANT_FILE;
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  if (prev === undefined) delete process.env.WARDEN_HOME;
  else process.env.WARDEN_HOME = prev;
  if (prevFile !== undefined) process.env.WARDEN_GRANT_FILE = prevFile;
});

describe("loadGrantFile", () => {
  it("loads a well-formed grant", () => {
    const k = writeGrant();
    assert.equal(loadGrantFile()?.wallet, k.wallet);
  });

  it("returns null for a missing file, junk JSON, a bad wallet, or no secret", () => {
    assert.equal(loadGrantFile(), null);
    writeFileSync(path.join(home, "grant.json"), "{not json");
    assert.equal(loadGrantFile(), null);
    writeGrant(undefined, { wallet: "0x" + "ab".repeat(20) });
    assert.equal(loadGrantFile(), null);
    writeGrant(undefined, { secretKey: "" });
    assert.equal(loadGrantFile(), null);
  });
});

describe("archiveGrant — kill must never destroy the key", () => {
  it("moves the grant into the archive, byte-for-byte, and disarms the agent", () => {
    const k = writeGrant();
    const before = readFileSync(path.join(home, "grant.json"), "utf8");
    const r = archiveGrant();
    assert.equal(r.ok, true);
    assert.equal(existsSync(path.join(home, "grant.json")), false, "agent is disarmed");
    const archived = path.join(grantArchiveDir(), `${k.wallet}.json`);
    assert.equal(readFileSync(archived, "utf8"), before, "the key survived intact");
    assert.equal(loadGrantFile(), null);
  });

  it("the archived wallet is still recoverable afterwards", () => {
    const k = writeGrant();
    archiveGrant();
    const rec = listRecoverableGrants();
    assert.equal(rec.length, 1);
    assert.equal(rec[0]!.wallet, k.wallet);
    assert.equal(rec[0]!.secretKey, k.secretKey);
  });

  it("with nothing to archive it reports so and touches nothing", () => {
    const r = archiveGrant();
    assert.deepEqual(r, { ok: false, reason: "no grant" });
  });

  it("if the archive can't be written, the original is LEFT IN PLACE", () => {
    const k = writeGrant();
    // A FILE where the archive directory should be makes mkdir/copy fail.
    writeFileSync(path.join(home, "grants"), "i am a file, not a directory");
    const r = archiveGrant();
    assert.equal(r.ok, false);
    assert.equal(loadGrantFile()?.wallet, k.wallet, "the key is still in grant.json");
  });

  it("a second kill of a new wallet does not overwrite the first wallet's archive", () => {
    const a = writeGrant();
    archiveGrant();
    const b = writeGrant();
    archiveGrant();
    const wallets = listRecoverableGrants().map((g) => g.wallet).sort();
    assert.deepEqual(wallets, [a.wallet, b.wallet].sort());
  });
});

describe("listRecoverableGrants", () => {
  it("lists the active wallet first, then retired ones, newest first, without duplicates", () => {
    const old = generateAgentKeypair();
    const mid = generateAgentKeypair();
    mkdirSync(grantArchiveDir(), { recursive: true });
    for (const [k, t] of [[old, 1], [mid, 50]] as const) {
      writeFileSync(path.join(grantArchiveDir(), `${k.wallet}.json`), JSON.stringify({ wallet: k.wallet, secretKey: k.secretKey, grantedAt: t }));
    }
    const live = writeGrant(undefined, { grantedAt: 200 });
    // The active wallet also appears in the archive (copied, not yet removed) — listed once.
    writeFileSync(path.join(grantArchiveDir(), `${live.wallet}.json`), JSON.stringify({ wallet: live.wallet, secretKey: live.secretKey, grantedAt: 200 }));
    const list = listRecoverableGrants().map((g) => g.wallet);
    assert.deepEqual(list, [live.wallet, mid.wallet, old.wallet]);
  });

  it("a corrupt archive entry does not hide the good ones", () => {
    const good = generateAgentKeypair();
    mkdirSync(grantArchiveDir(), { recursive: true });
    writeFileSync(path.join(grantArchiveDir(), "garbage.json"), "{{{");
    writeFileSync(path.join(grantArchiveDir(), `${good.wallet}.json`), JSON.stringify({ wallet: good.wallet, secretKey: good.secretKey, grantedAt: 1 }));
    assert.deepEqual(listRecoverableGrants().map((g) => g.wallet), [good.wallet]);
  });
});
