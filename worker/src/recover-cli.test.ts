/**
 * Recovery moves or exposes the WHOLE wallet, so the properties worth pinning
 * are the refusals: nothing is shown or sent without an explicit confirmation,
 * and the sweep plan never leaves rent or dust behind.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it, after } from "node:test";
import { CASH } from "../../packages/core/src/index";
import { SWEEP_FEE_LAMPORTS, finalSolAmount, planSweep, type SweepToken } from "./recover-cli";
import { generateAgentKeypair } from "./solana";

const tok = (over: Partial<SweepToken> = {}): SweepToken => ({
  mint: CASH.USDC,
  account: "Acct1111111111111111111111111111111111111111",
  amount: 5_000_000n,
  decimals: 6,
  programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  ...over,
});

describe("planSweep", () => {
  it("moves a funded token, then closes its account, then sweeps SOL LAST", () => {
    const steps = planSweep([tok()]);
    assert.deepEqual(steps.map((s) => s.kind), ["token", "close", "sol"]);
  });

  it("an EMPTY token account is closed (to recover its rent) but nothing is transferred from it", () => {
    const steps = planSweep([tok({ amount: 0n })]);
    assert.deepEqual(steps.map((s) => s.kind), ["close", "sol"]);
  });

  it("every account gets closed — a sweep that leaves rent behind is not a sweep", () => {
    const steps = planSweep([tok(), tok({ account: "Acct2", amount: 0n }), tok({ account: "Acct3", amount: 9n })]);
    assert.equal(steps.filter((s) => s.kind === "close").length, 3);
    assert.equal(steps.filter((s) => s.kind === "token").length, 2);
    assert.equal(steps.at(-1)?.kind, "sol");
  });

  it("an empty wallet still plans the final SOL step (the caller decides it's a no-op)", () => {
    assert.deepEqual(planSweep([]).map((s) => s.kind), ["sol"]);
  });
});

describe("finalSolAmount", () => {
  it("leaves exactly one signature's fee behind", () => {
    assert.equal(finalSolAmount(1_000_000n), 1_000_000n - SWEEP_FEE_LAMPORTS);
  });

  it("never goes negative — a wallet with only dust sends nothing", () => {
    assert.equal(finalSolAmount(SWEEP_FEE_LAMPORTS), 0n);
    assert.equal(finalSolAmount(1n), 0n);
    assert.equal(finalSolAmount(0n), 0n);
  });
});

describe("recover CLI — refusals", () => {
  const home = mkdtempSync(path.join(tmpdir(), "warden-recover-"));
  const k = generateAgentKeypair();
  writeFileSync(
    path.join(home, "grant.json"),
    JSON.stringify({ wallet: k.wallet, secretKey: k.secretKey, caps: {}, grantedAt: 1, expiresAt: 9e9, chainId: 101 }),
  );
  after(() => rmSync(home, { recursive: true, force: true }));

  const run = (...args: string[]) =>
    spawnSync(process.execPath, ["--import", "tsx", path.resolve("worker/src/recover-cli.ts"), ...args], {
      env: { ...process.env, WARDEN_HOME: home },
      encoding: "utf8",
      input: "", // no TTY
      timeout: 60_000,
    });

  it("`export` without a terminal or --yes REFUSES and prints NO secret", () => {
    const r = run("export");
    assert.notEqual(r.status, 0);
    assert.equal(r.stdout.includes(k.secretKey), false, "the key must not appear on stdout");
    assert.equal(r.stderr.includes(k.secretKey), false);
  });

  it("`sweep` without a terminal or --yes REFUSES before sending anything", () => {
    const r = run("sweep", generateAgentKeypair().wallet);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr + r.stdout, /refusing to run without a terminal|cancelled|simulation|RPC|fetch/i);
  });

  it("`sweep` rejects a malformed destination up front", () => {
    const r = run("sweep", "not-an-address", "--yes");
    assert.equal(r.status, 2);
    assert.match(r.stderr, /not a valid Solana address/);
  });

  it("`sweep` refuses to 'sweep' the wallet into itself", () => {
    const r = run("sweep", k.wallet, "--yes");
    assert.equal(r.status, 2);
    assert.match(r.stderr, /itself/);
  });

  it("a missing destination prints usage", () => {
    const r = run("sweep");
    assert.equal(r.status, 2);
    assert.match(r.stderr, /usage/);
  });

  it("with --yes, `export` prints the key as base58 and as a JSON array", () => {
    const r = run("export", "--yes");
    assert.equal(r.status, 0);
    assert.ok(r.stdout.includes(k.secretKey));
    assert.match(r.stdout, /\[\d+(,\d+){63}\]/);
  });
});
