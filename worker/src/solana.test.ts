import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Keypair } from "@solana/web3.js";
import bs58 from "bs58";
import { CASH, SOLANA_DEVNET, SOLANA_MAINNET } from "../../packages/core/src/index";
import { generateAgentKeypair, keypairFromGrant, rpcUrlFor, tradableSolLamports, type AccountBalances } from "./solana";

describe("agent keypair", () => {
  it("generateAgentKeypair returns a wallet + secret that load back to the SAME wallet", () => {
    const k = generateAgentKeypair();
    assert.equal(keypairFromGrant(k).publicKey.toBase58(), k.wallet);
  });

  it("each generated wallet is unique", () => {
    assert.notEqual(generateAgentKeypair().wallet, generateAgentKeypair().wallet);
  });

  it("REFUSES a grant whose secret does not match its advertised wallet", () => {
    // A tampered or mixed-up grant file must never sign as a different account
    // than the one being displayed and funded.
    const a = generateAgentKeypair();
    const b = generateAgentKeypair();
    assert.throws(() => keypairFromGrant({ wallet: a.wallet, secretKey: b.secretKey }), /does not match/);
  });

  it("REFUSES a secret that is not base58 or not 64 bytes", () => {
    const k = generateAgentKeypair();
    assert.throws(() => keypairFromGrant({ wallet: k.wallet, secretKey: "0OIl-not-base58" }), /base58/);
    assert.throws(() => keypairFromGrant({ wallet: k.wallet, secretKey: bs58.encode(new Uint8Array(32)) }), /64 bytes/);
  });

  it("a real web3.js keypair round-trips through the grant format", () => {
    const kp = Keypair.generate();
    const loaded = keypairFromGrant({ wallet: kp.publicKey.toBase58(), secretKey: bs58.encode(kp.secretKey) });
    assert.equal(loaded.publicKey.toBase58(), kp.publicKey.toBase58());
  });
});

describe("rpcUrlFor", () => {
  it("uses the cluster's public RPC by default", () => {
    assert.match(rpcUrlFor(SOLANA_MAINNET, {}), /mainnet-beta/);
    assert.match(rpcUrlFor(SOLANA_DEVNET, {}), /devnet/);
  });

  it("honours the owner's override per cluster, and ignores blanks", () => {
    assert.equal(rpcUrlFor(SOLANA_MAINNET, { rpcMainnet: " https://rpc.example/m " }), "https://rpc.example/m");
    assert.equal(rpcUrlFor(SOLANA_DEVNET, { rpcDevnet: "https://rpc.example/d" }), "https://rpc.example/d");
    assert.match(rpcUrlFor(SOLANA_MAINNET, { rpcMainnet: "   " }), /mainnet-beta/);
    // A mainnet override must never leak onto devnet.
    assert.match(rpcUrlFor(SOLANA_DEVNET, { rpcMainnet: "https://rpc.example/m" }), /devnet/);
  });
});

describe("tradableSolLamports", () => {
  const b = (lamports: bigint, wsol = 0n): AccountBalances => ({
    lamports,
    cashUsdg: 0n,
    tokens: new Map(wsol ? [[CASH.WSOL, wsol]] : []),
  });

  it("never offers the fee reserve for trading", () => {
    assert.equal(tradableSolLamports(b(10_000_000n)), 0n);
    assert.equal(tradableSolLamports(b(5_000_000n)), 0n);
    assert.equal(tradableSolLamports(b(110_000_000n)), 100_000_000n);
  });

  it("adds already-wrapped SOL on top", () => {
    assert.equal(tradableSolLamports(b(10_000_000n, 7n)), 7n);
  });
});
