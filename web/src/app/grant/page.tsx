"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Info } from "@/components/Info";
import { LogoMark } from "@/components/Logo";
import { CopyBtn, KeyExport } from "@/components/KeyExport";
import {
  CASH,
  SOLANA_DEVNET,
  SOLANA_MAINNET,
  explorerAddressUrl,
  isSolanaAddress,
  isValidCustomToken,
  type CustomToken,
} from "@warden/core";
import {
  FAUCET_URL,
  RECOMMENDED_SOL,
  createAgentWallet,
  discardGrant,
  getStatus,
  previewKey,
  rearmArchived,
  renewGrant,
  restoreAgentWallet,
  type AgentStatus,
  type GrantCaps,
  type WalletPreview,
} from "@/lib/session";
import { formatRaw, lamportsToSol, shortAddr, tokenBook, usdcToNumber } from "@/lib/format";

const DEFAULTS: GrantCaps = {
  perTradeUsdg: 50,
  dailyUsdg: 500,
  expiryDays: 14,
  maxDrawdownPct: 10,
  maxOpsPerDay: 48,
};

/** One-click cap presets — pick a temperament, tweak if you like, ride. */
const PRESETS: { id: string; label: string; blurb: string; caps: GrantCaps }[] = [
  {
    id: "cautious",
    label: "🌱 cautious",
    blurb: "dip a toe — tiny trades, tight leash",
    caps: { perTradeUsdg: 10, dailyUsdg: 50, expiryDays: 7, maxDrawdownPct: 5, maxOpsPerDay: 24 },
  },
  {
    id: "balanced",
    label: "⚖️ balanced",
    blurb: "the sensible default",
    caps: DEFAULTS,
  },
  {
    id: "bold",
    label: "🚀 bold",
    blurb: "bigger trades, wider caps",
    caps: { perTradeUsdg: 200, dailyUsdg: 2000, expiryDays: 30, maxDrawdownPct: 15, maxOpsPerDay: 96 },
  },
];

const sameCaps = (a: GrantCaps, b: GrantCaps) =>
  (Object.keys(a) as (keyof GrantCaps)[]).every((k) => a[k] === b[k]);

const DEVNET = SOLANA_DEVNET; // 103 — practice
const MAINNET = SOLANA_MAINNET; // 101 — real funds

// Remembering "I backed this key up" is a per-viewer convenience only. The key
// itself is NEVER stored in the browser.
const backupFlagKey = (wallet: string) => `warden.backedup.${wallet}`;
function readBackupFlag(wallet: string): boolean {
  try {
    return localStorage.getItem(backupFlagKey(wallet)) === "1";
  } catch {
    return false;
  }
}
function writeBackupFlag(wallet: string) {
  try {
    localStorage.setItem(backupFlagKey(wallet), "1");
  } catch {
    /* private mode — the user just sees the step again next visit */
  }
}

function chainLabel(id: number): string {
  return id === DEVNET ? `devnet · practice` : `mainnet · real money`;
}

/** Parse the withdrawal-address textarea: one per line (or comma/space separated). */
function parseAddresses(text: string): { list: string[]; bad: string[] } {
  const parts = text.split(/[\s,]+/).filter(Boolean);
  const list: string[] = [];
  const bad: string[] = [];
  for (const p of parts) {
    if (!isSolanaAddress(p)) bad.push(p);
    else if (!list.includes(p)) list.push(p);
  }
  return { list, bad };
}

export default function GrantPage() {
  const [caps, setCaps] = useState<GrantCaps>(DEFAULTS);
  const [chainId, setChainId] = useState<number>(DEVNET);
  const [mainnetAck, setMainnetAck] = useState(false);
  const [withdrawText, setWithdrawText] = useState("");
  const [status, setStatus] = useState<AgentStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [backedUp, setBackedUp] = useState(false);
  const [keyShown, setKeyShown] = useState(false);
  const [ack, setAck] = useState(false);
  // ── restore: bring an already-funded wallet back from its exported key ────
  const [mode, setMode] = useState<"create" | "restore">("create");
  const [restoreKey, setRestoreKey] = useState("");
  const [preview, setPreview] = useState<WalletPreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  // Swapping the ACTIVE wallet for another one you own. Switching archives the
  // outgoing wallet (with its key) instead of destroying it.
  const [switching, setSwitching] = useState(false);
  const [customTokens, setCustomTokens] = useState<CustomToken[]>([]);
  const [renewing, setRenewing] = useState(false);

  const grant = status?.exists ? status.grant : undefined;
  const wallet = grant?.wallet;

  const refresh = useCallback(async () => {
    try {
      setStatus(await getStatus());
    } catch {
      /* transient — keep the last reading */
    }
  }, []);

  useEffect(() => {
    void refresh();
    fetch("/api/settings")
      .then((r) => (r.ok ? r.json() : null))
      .then((v: { values?: { customTokens?: unknown[] } } | null) => {
        setCustomTokens((v?.values?.customTokens ?? []).filter(isValidCustomToken) as CustomToken[]);
      })
      .catch(() => setCustomTokens([]));
  }, [refresh]);

  // Poll live balances while a wallet exists (the "fund it" step watches them land).
  useEffect(() => {
    if (!wallet) return;
    setBackedUp(readBackupFlag(wallet));
    const id = setInterval(() => void refresh(), 8000);
    return () => clearInterval(id);
  }, [wallet, refresh]);

  const set = (k: keyof GrantCaps) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setCaps((c) => ({ ...c, [k]: Number(e.target.value) }));

  const isMainnet = chainId === MAINNET;
  // Mainnet is real money — the create button stays locked until the user
  // explicitly owns that (the key is plaintext-local; funding discipline is the seatbelt).
  const createBlocked = isMainnet && !mainnetAck;
  const withdrawals = parseAddresses(withdrawText);

  const walletOpts = () => ({
    chainId,
    caps,
    withdrawalAddresses: withdrawals.list,
    acknowledgeRisk: isMainnet ? mainnetAck : undefined,
  });

  function precheck(): boolean {
    if (withdrawals.bad.length > 0) {
      setError(`not a Solana address: ${withdrawals.bad[0]!.slice(0, 44)}`);
      return false;
    }
    return true;
  }

  async function onCreate() {
    setError(null);
    if (!precheck()) return;
    setBusy("generating the keypair…");
    try {
      await createAgentWallet(walletOpts());
      setSwitching(false);
      setAck(false);
      setKeyShown(false);
      setBackedUp(false);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setBusy(null);
  }

  /** Which wallet does this key control, and what's in it? Read-only; nothing is stored. */
  async function checkKey() {
    setError(null);
    setPreview(null);
    setPreviewing(true);
    try {
      setPreview(await previewKey(restoreKey.trim(), chainId));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setPreviewing(false);
  }

  /** Re-arm the funded wallet under the caps above. */
  async function onRestore() {
    setError(null);
    if (!precheck()) return;
    setBusy("arming…");
    try {
      const r = await restoreAgentWallet(restoreKey.trim(), walletOpts());
      // They just pasted the key, so it is demonstrably backed up — skip the backup gate.
      writeBackupFlag(r.wallet);
      setBackedUp(true);
      setRestoreKey("");
      setPreview(null);
      setSwitching(false);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setBusy(null);
  }

  async function onRearm(archivedWallet: string) {
    setError(null);
    if (!precheck()) return;
    setBusy("arming…");
    try {
      const r = await rearmArchived(archivedWallet, walletOpts());
      writeBackupFlag(r.wallet); // the key is on this machine already
      setBackedUp(true);
      setSwitching(false);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setBusy(null);
  }

  /** Fresh expiry for the SAME wallet, same caps. Nothing is sent on-chain, nothing moves. */
  async function onRenew() {
    setError(null);
    setRenewing(true);
    try {
      await renewGrant();
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setRenewing(false);
  }

  function confirmBackup() {
    if (!wallet) return;
    writeBackupFlag(wallet);
    setBackedUp(true);
  }

  async function onStop() {
    const sol = status?.balances ? lamportsToSol(status.balances.lamports) : 0;
    const usdc = status?.balances ? usdcToNumber(status.balances.cashUsdg) : 0;
    if (sol > 0 || usdc > 0) {
      const ok = window.confirm(
        `This wallet still holds ${sol.toFixed(4)} SOL and ${usdc.toFixed(2)} USDC.\n\n` +
          `Stopping the agent does NOT move them. The key is archived on this machine ` +
          `(export it any time from "recover funds" on the dashboard), but until you do, ` +
          `nothing manages those funds.\n\nStop the agent anyway?`,
      );
      if (!ok) return;
    }
    await discardGrant().catch(() => {});
    setAck(false);
    setKeyShown(false);
    setBackedUp(false);
    setMainnetAck(false);
    await refresh();
  }

  // Once a grant exists, the truth is what's IN it — not the selector state.
  const activeChainId = grant ? grant.chainId : chainId;
  const grantIsDevnet = (grant?.chainId ?? DEVNET) === DEVNET;
  const bal = status?.balances ?? null;
  const sol = bal ? lamportsToSol(bal.lamports) : null;
  const usdc = bal ? usdcToNumber(bal.cashUsdg) : null;
  const solFunded = (sol ?? 0) >= RECOMMENDED_SOL / 5; // ≥ 0.01 SOL covers fees + rent for a while
  const usdcFunded = (usdc ?? 0) > 0;
  const book = tokenBook(customTokens);
  const otherHoldings = bal
    ? Object.entries(bal.tokens)
        .filter(([mint, raw]) => mint !== CASH.USDC && BigInt(raw) > 0n)
        .map(([mint, raw]) => {
          const t = book.get(mint);
          return { mint, symbol: t?.symbol ?? shortAddr(mint), amount: t ? formatRaw(BigInt(raw), t.decimals) : `${raw} raw` };
        })
    : [];

  const loading = status === null;
  const showForm = !loading && (!grant || switching);
  const showBackup = !!grant && !backedUp && !switching;
  const showFund = !!grant && backedUp && !switching;

  return (
    <>
      <header className="topbar">
        <Link href="/" className="brand" style={{ color: "inherit", textDecoration: "none" }}>
          <span className="arrow"><LogoMark size={20} /></span>
          <span>warden</span>
        </Link>
        <span className={`chain-pill ${activeChainId === MAINNET ? "mainnet" : ""}`}>
          <span className="dot" />
          Solana · {chainLabel(activeChainId)}
        </span>
      </header>

      <main className="grant-shell">
        {loading && <div className="grant-panel mono">loading…</div>}

        {/* ─── phase 1: pick a cluster, set caps, create (or restore) the wallet ── */}
        {showForm && (
          <div className="grant-panel">
            {switching && grant && (
              <div className="switch-note">
                You&apos;re running <span className="mono">{shortAddr(grant.wallet)}</span> right now.
                Arming another wallet makes <b>that</b> one the active agent instead — your current
                wallet is <b>archived on this machine with its key</b>, so nothing is lost and you can
                switch back anytime.
                <button
                  className="copy-btn"
                  style={{ marginTop: 10 }}
                  onClick={() => {
                    setSwitching(false);
                    setError(null);
                    setPreview(null);
                    setRestoreKey("");
                  }}
                >
                  ← never mind, keep {shortAddr(grant.wallet)}
                </button>
              </div>
            )}
            <div className="mode-tabs">
              <button
                type="button"
                className={`mode-tab ${mode === "create" ? "on" : ""}`}
                onClick={() => {
                  setMode("create");
                  setError(null);
                }}
              >
                new wallet
              </button>
              <button
                type="button"
                className={`mode-tab ${mode === "restore" ? "on" : ""}`}
                onClick={() => {
                  setMode("restore");
                  setError(null);
                }}
              >
                restore from a key
              </button>
            </div>

            <h1 className="grant-title">
              {mode === "create" ? "Create your agent's wallet" : "Restore your agent's wallet"}
            </h1>
            <p className="grant-sub">
              {mode === "create" ? (
                <>
                  No wallet to connect. warden generates a fresh Solana keypair{" "}
                  <Info>A keypair is just a private key and its public address. It&apos;s created on this machine by the dashboard&apos;s server and saved to ~/.warden/grant.json with owner-only permissions. You&apos;ll be asked to back the key up before going further.</Info>{" "}
                  for the agent and gives <b>you</b> the key. You set the spending limits below —
                  warden&apos;s own policy layer enforces them before every trade. They&apos;re
                  guard-rails against bugs and bad decisions, <b>not a vault</b>: the most the agent can
                  ever lose is <b>the amount you fund it with</b>.
                </>
              ) : (
                <>
                  Already have an agent wallet? Paste its <b>secret key</b> (the base58 string you
                  exported, or a Solana CLI <code>id.json</code>) and the very same wallet comes back —
                  same address, same funds — armed under the caps you set below. This is the way back in
                  after a stop or on a new machine. Nothing is sent on-chain.
                </>
              )}
            </p>

            <div className="chain-choice">
              <button
                type="button"
                className={`chain-card ${!isMainnet ? "selected" : ""}`}
                onClick={() => setChainId(DEVNET)}
              >
                <span className="chain-card-title">🌲 Practice (devnet)</span>
                <span className="chain-card-body">
                  Free play-money SOL from a faucet. Jupiter has no devnet market, so the agent trades a
                  simulated paper book at real live prices. Best place to watch it work before risking
                  anything.
                </span>
              </button>
              <button
                type="button"
                className={`chain-card danger ${isMainnet ? "selected" : ""}`}
                onClick={() => setChainId(MAINNET)}
              >
                <span className="chain-card-title">⚔️ Real money (mainnet)</span>
                <span className="chain-card-body">
                  Solana mainnet — real SOL and USDC, real swaps via Jupiter. Only when you&apos;re
                  ready; live trading is still a separate switch in settings.
                </span>
              </button>
            </div>

            {isMainnet && (
              <div className="mainnet-warning">
                <b>This is real money.</b> The agent&apos;s secret key is generated and stored in plain
                text on <b>this machine</b> (<code>~/.warden/grant.json</code>, owner-only permissions) —
                anyone with access to it controls the funds. There is no recovery service and no undo.
                The caps below are enforced by warden&apos;s own code, <b>not by the blockchain</b>, so{" "}
                <b>the amount you fund the wallet with is the most it can lose.</b> Only fund what you
                can afford to lose.
                <label className="ack-row" style={{ marginTop: 10 }}>
                  <input
                    type="checkbox"
                    checked={mainnetAck}
                    onChange={(e) => setMainnetAck(e.target.checked)}
                  />
                  <span>
                    I understand — real funds, a key stored locally in plain text, caps enforced by
                    software, and I&apos;ll only fund what I can afford to lose.
                  </span>
                </label>
              </div>
            )}

            {mode === "restore" && (
              <div className="restore-box">
                <span className="field-label">the wallet&apos;s secret key</span>
                <input
                  className="restore-input mono"
                  type="password"
                  placeholder="base58 secret key (the one you exported)"
                  value={restoreKey}
                  onChange={(e) => {
                    setRestoreKey(e.target.value);
                    setPreview(null);
                  }}
                  autoComplete="off"
                />
                <button className="copy-btn" onClick={() => void checkKey()} disabled={previewing || !restoreKey.trim()}>
                  {previewing ? "checking…" : "check this wallet"}
                </button>

                {preview && (
                  <div className="restore-preview mono">
                    <div>
                      <span className="rk">this key controls</span>
                      <span className="rv" style={{ wordBreak: "break-all" }}>{preview.wallet}</span>
                    </div>
                    <div>
                      <span className="rk">which holds</span>
                      <span className="rv">
                        {preview.balances
                          ? `${usdcToNumber(preview.balances.cashUsdg).toFixed(2)} USDC · ${lamportsToSol(preview.balances.lamports).toFixed(4)} SOL`
                          : `couldn't read it (${preview.balancesError ?? "RPC error"})`}
                      </span>
                    </div>
                    <div className="restore-confirm">
                      {preview.balances && (BigInt(preview.balances.cashUsdg) > 0n || BigInt(preview.balances.lamports) > 0n)
                        ? "✓ Funds found — arm it below and your agent trades again."
                        : "Nothing there on this cluster. Check the practice/real-money choice above, or try another key."}
                    </div>
                  </div>
                )}
              </div>
            )}

            {mode === "restore" && (status?.archived ?? []).length > 0 && (
              <div className="restore-box">
                <span className="field-label">or re-arm a wallet already on this machine</span>
                {status!.archived!.map((a) => (
                  <div key={a.wallet} className="restore-preview mono" style={{ display: "flex", gap: 10, alignItems: "center" }}>
                    <span style={{ flex: 1 }}>
                      {shortAddr(a.wallet)} · {a.chainId === DEVNET ? "devnet" : "mainnet"}
                    </span>
                    <button
                      className="copy-btn"
                      disabled={busy !== null || (a.chainId === MAINNET && !mainnetAck)}
                      title={a.chainId === MAINNET && !mainnetAck ? "tick the real-money acknowledgement above first" : undefined}
                      onClick={() => void onRearm(a.wallet)}
                    >
                      re-arm
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="preset-row">
              {PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={`preset-card ${sameCaps(caps, p.caps) ? "selected" : ""}`}
                  onClick={() => setCaps(p.caps)}
                >
                  <span className="preset-label">{p.label}</span>
                  <span className="preset-blurb">{p.blurb}</span>
                  <span className="preset-caps mono">
                    {p.caps.perTradeUsdg}/trade · {p.caps.dailyUsdg}/day · {p.caps.maxDrawdownPct}% breaker ·{" "}
                    {p.caps.expiryDays}d grant
                  </span>
                </button>
              ))}
            </div>

            <p className="field-lead">Pick a preset above, or fine-tune the limits:</p>
            <div className="grant-fields">
              <label className="field">
                <span className="field-label">most it can spend on one trade</span>
                <span className="field-input">
                  <input type="number" min={1} value={caps.perTradeUsdg} onChange={set("perTradeUsdg")} />
                  <span className="field-unit">USDC</span>
                </span>
              </label>
              <label className="field">
                <span className="field-label">most it can spend in a day</span>
                <span className="field-input">
                  <input type="number" min={1} value={caps.dailyUsdg} onChange={set("dailyUsdg")} />
                  <span className="field-unit">USDC</span>
                </span>
              </label>
              <label className="field">
                <span className="field-label">
                  auto-expire the grant after{" "}
                  <Info>A safety timer. After this many days the worker refuses to trade on its own — so a forgotten agent can&apos;t trade forever. Renewing is free and moves nothing.</Info>
                </span>
                <span className="field-input">
                  <input type="number" min={1} max={90} value={caps.expiryDays} onChange={set("expiryDays")} />
                  <span className="field-unit">days</span>
                </span>
              </label>
              <label className="field">
                <span className="field-label">most trades per day</span>
                <span className="field-input">
                  <input type="number" min={1} value={caps.maxOpsPerDay} onChange={set("maxOpsPerDay")} />
                  <span className="field-unit">trades</span>
                </span>
              </label>
              <label className="field">
                <span className="field-label">
                  stop if it&apos;s down by{" "}
                  <Info>A circuit breaker. If the book drops this far from its best value, the worker stops trading automatically to stem the bleeding.</Info>
                </span>
                <span className="field-input">
                  <input type="number" min={1} max={50} value={caps.maxDrawdownPct} onChange={set("maxDrawdownPct")} />
                  <span className="field-unit">%</span>
                </span>
              </label>
            </div>

            <label className="field" style={{ marginTop: 14 }}>
              <span className="field-label">
                withdrawal addresses (optional){" "}
                <Info>Addresses the agent is allowed to send USDC to (chat /transfer). Leave this empty and the agent cannot send funds out at all — it can only swap. You can always move funds yourself by exporting the key.</Info>
              </span>
              <textarea
                className="restore-input mono"
                rows={2}
                placeholder="one Solana address per line — leave empty so the agent cannot send funds out"
                value={withdrawText}
                onChange={(e) => setWithdrawText(e.target.value)}
                spellCheck={false}
              />
              {withdrawals.bad.length > 0 && (
                <span className="field-hint" style={{ color: "var(--red)" }}>
                  not a Solana address: {withdrawals.bad[0]!.slice(0, 44)}
                </span>
              )}
            </label>

            <div className="grant-summary">
              <b>In plain English:</b> on {isMainnet ? "real money" : "practice"}, warden will let this
              agent trade at most <b>{caps.perTradeUsdg} USDC</b> per trade, <b>{caps.dailyUsdg} USDC</b>{" "}
              per day, and <b>{caps.maxOpsPerDay}</b> trades per day. It stops itself if it&apos;s down{" "}
              <b>{caps.maxDrawdownPct}%</b>, and the grant auto-expires in <b>{caps.expiryDays} days</b>.{" "}
              {withdrawals.list.length === 0
                ? "It cannot send funds out to anyone. "
                : `It may send USDC only to the ${withdrawals.list.length} address${withdrawals.list.length === 1 ? "" : "es"} you listed. `}
              These limits are enforced by warden&apos;s own code, not the chain — the wallet&apos;s
              balance is the real ceiling.
            </div>

            {mode === "create" ? (
              <button className="grant-btn" onClick={() => void onCreate()} disabled={busy !== null || createBlocked}>
                {busy ??
                  (createBlocked
                    ? "acknowledge the real-funds warning above first"
                    : `Create my agent (${isMainnet ? "real money" : "practice"})`)}
              </button>
            ) : (
              <button
                className="grant-btn"
                onClick={() => void onRestore()}
                disabled={busy !== null || createBlocked || !preview}
              >
                {busy ??
                  (createBlocked
                    ? "acknowledge the real-funds warning above first"
                    : !preview
                      ? "check your key above first"
                      : `Restore & arm ${shortAddr(preview.wallet)}`)}
              </button>
            )}
            {error && <div className="grant-error mono">{error}</div>}

            <div className="grant-note">
              {mode === "create"
                ? "The keypair is generated by the dashboard's server on this machine and written to ~/.warden/grant.json (owner-only). It never leaves this machine and is never shown unless you export it — you'll be asked to back it up on the next screen."
                : "The key you paste is sent only to the dashboard's server on this machine, which writes it to ~/.warden/grant.json (owner-only) so the worker can trade. It is not stored in the browser. Restoring moves no funds."}
            </div>
          </div>
        )}

        {/* ─── phase 2: back up the key (mandatory gate) ───────────────── */}
        {showBackup && grant && (
          <div className="grant-panel">
            <h1 className="grant-title">back up your agent key</h1>
            <p className="grant-sub">
              This key <b>is</b> the wallet — it controls <b>every dollar you fund it with</b>, and it
              exists only in <code>~/.warden</code> on this machine. If this disk dies and you have no
              copy, the funds are gone; we can&apos;t recover it for you. Export it, store it somewhere
              safe (a password manager), then confirm below.
            </p>

            <KeyExport onRevealed={() => setKeyShown(true)} buttonLabel="🔑 export my agent key" />

            <label className="ack-row" style={{ marginTop: 14 }}>
              <input type="checkbox" checked={ack} disabled={!keyShown} onChange={(e) => setAck(e.target.checked)} />
              <span>
                I&apos;ve saved my agent key somewhere safe. I understand losing it means losing the funds
                {keyShown ? "." : " (export it first to enable this)."}
              </span>
            </label>

            <button className="grant-btn" onClick={confirmBackup} disabled={!ack || !keyShown}>
              I&apos;ve backed it up — show me how to fund it
            </button>

            <div className="grant-note">
              agent wallet: <span className="mono">{shortAddr(grant.wallet)}</span> ·{" "}
              {chainLabel(grant.chainId)}. The address is public and safe to share; the key is not.
            </div>
          </div>
        )}

        {/* ─── phase 3: fund the wallet ────────────────────────────────── */}
        {showFund && grant && (
          <div className="grant-panel">
            {/* Grant expiry — renewal is one click, free (no on-chain action, same wallet). */}
            {(() => {
              const secsLeft = grant.expiresAt - Math.floor(Date.now() / 1000);
              if (secsLeft > 3 * 86_400) return null;
              const expired = secsLeft <= 0;
              return (
                <div className={expired ? "renew-note expired" : "renew-note"}>
                  {expired ? (
                    <>⏳ <b>Your agent&apos;s grant has expired</b> — it stopped trading (the safety timer did its job). Your funds are untouched.</>
                  ) : (
                    <>⏳ <b>Your agent&apos;s grant expires in {Math.max(1, Math.ceil(secsLeft / 86_400))} day{secsLeft > 86_400 ? "s" : ""}.</b></>
                  )}{" "}
                  Renewing is free and instant — same wallet, same funds, fresh expiry under the same
                  caps. Nothing is sent on-chain.
                  <button className="grant-btn" style={{ marginTop: 10, width: "100%" }} onClick={() => void onRenew()} disabled={renewing}>
                    {renewing ? "renewing…" : "renew the grant (free)"}
                  </button>
                </div>
              );
            })()}

            <h1 className="grant-title">fund your agent</h1>
            <p className="grant-sub">
              {grantIsDevnet ? (
                <>
                  This is a <b>devnet</b> wallet — practice only. Grab free SOL from the faucet if you
                  like; it has no value, and Jupiter has no devnet market, so the agent trades its{" "}
                  <b>paper book</b> either way.
                </>
              ) : (
                <>
                  Send <b>~{RECOMMENDED_SOL} SOL</b> (network fees and rent) and some <b>USDC</b>{" "}
                  (trading capital) on <b>Solana mainnet</b> to the address below. <b>Real funds</b> —
                  double-check the address and start with a small test amount.{" "}
                  <b>Only fund what you can afford to lose:</b> warden&apos;s caps are software, so the
                  amount in this wallet is the most it can ever lose.
                </>
              )}
            </p>

            <div className="paper-note mono" style={{ marginBottom: 14 }}>
              📜{" "}
              {status?.mode === "paper" ? (
                <b>Already running on paper.</b>
              ) : (
                <>
                  <b>Starts on paper.</b> Run <b>warden start</b> and it begins trading on paper.
                </>
              )}{" "}
              Real live prices, simulated fills — no funding needed to watch it work. Head to the{" "}
              <Link href="/">dashboard</Link>. Going live also needs the live-trading switch in{" "}
              <Link href="/settings">settings</Link>, which is OFF until you turn it on yourself.
            </div>

            <div className="fund-addr mono">
              <span className="rk">agent wallet address · {chainLabel(grant.chainId)}</span>
              <span className="rv" style={{ wordBreak: "break-all" }}>{grant.wallet}</span>
              <CopyBtn value={grant.wallet} label="copy address" />
            </div>

            <div className="fund-balances">
              <div className={`fund-bal ${solFunded ? "ok" : ""}`}>
                <span className="fund-bal-k">SOL (fees)</span>
                <span className="fund-bal-v mono">{sol !== null ? sol.toFixed(4) : "…"}</span>
                <span className="fund-bal-s">
                  {solFunded ? "funded ✓" : `send ~${RECOMMENDED_SOL} SOL for fees and rent`}
                </span>
              </div>
              <div className={`fund-bal ${usdcFunded ? "ok" : ""}`}>
                <span className="fund-bal-k">USDC (capital)</span>
                <span className="fund-bal-v mono">{usdc !== null ? usdc.toFixed(2) : "…"}</span>
                <span className="fund-bal-s">
                  {grantIsDevnet
                    ? "devnet USDC isn't traded — practice uses a paper book"
                    : usdcFunded
                      ? "funded ✓"
                      : "the agent's trading capital"}
                </span>
              </div>
            </div>

            {otherHoldings.length > 0 && (
              <div className="caps" style={{ justifyContent: "center", marginTop: 10 }}>
                {otherHoldings.map((h) => (
                  <span key={h.mint} className="cap" title={h.mint}>
                    <b>{h.amount}</b> {h.symbol}
                  </span>
                ))}
              </div>
            )}

            {status?.balancesError && (
              <div className="grant-note err">
                couldn&apos;t read the wallet right now ({status.balancesError}) — that is{" "}
                <b>unknown, not zero</b>. A private RPC in <Link href="/settings">settings</Link> is
                smoother than the public one.
              </div>
            )}

            <div className="fund-actions">
              {grantIsDevnet ? (
                <a className="grant-btn" href={FAUCET_URL} target="_blank" rel="noreferrer" style={{ textAlign: "center", textDecoration: "none" }}>
                  open the devnet SOL faucet ↗
                </a>
              ) : (
                <a
                  className="grant-btn"
                  href={explorerAddressUrl(grant.chainId, grant.wallet)}
                  target="_blank"
                  rel="noreferrer"
                  style={{ textAlign: "center", textDecoration: "none" }}
                >
                  view on Solscan ↗
                </a>
              )}
              <button className="copy-btn" onClick={() => void refresh()}>
                refresh balances
              </button>
            </div>

            <div className="fund-ready mono">
              {grantIsDevnet ? (
                <>practice wallet — the agent runs its paper book. nothing here can trade for real.</>
              ) : solFunded && usdcFunded ? (
                <>
                  ✓ key backed up · ✓ SOL for fees · ✓ USDC capital — <b>ready for live trading</b>.
                  Run <b>warden start</b>, then turn on live trading in{" "}
                  <Link href="/settings">settings</Link> when you decide to.
                </>
              ) : (
                <>
                  waiting on {!solFunded && <b>SOL</b>}
                  {!solFunded && !usdcFunded && " and "}
                  {!usdcFunded && <b>USDC</b>} — this panel updates automatically. Until both land the
                  agent stays on its paper book. (No faucet on mainnet — send from your own wallet or
                  an exchange.)
                </>
              )}
            </div>

            <div className="grant-result mono" style={{ marginTop: 18 }}>
              <div>
                <span className="rk">cluster</span>
                <span className="rv">{chainLabel(grant.chainId)}</span>
              </div>
              <div>
                <span className="rk">wallet</span>
                <span className="rv">{shortAddr(grant.wallet)}</span>
              </div>
              <div>
                <span className="rk">expires</span>
                <span className="rv">{new Date(grant.expiresAt * 1000).toLocaleString()}</span>
              </div>
              <div>
                <span className="rk">withdrawals</span>
                <span className="rv">
                  {(grant.withdrawalAddresses ?? []).length === 0
                    ? "none — can't send funds out"
                    : `${grant.withdrawalAddresses!.length} registered`}
                </span>
              </div>
            </div>

            <div className="caps" style={{ justifyContent: "center", marginTop: 14 }}>
              <span className="cap">max <b>{grant.caps.perTradeUsdg} USDC</b>/trade</span>
              <span className="cap"><b>{grant.caps.dailyUsdg} USDC</b>/day</span>
              <span className="cap"><b>{grant.caps.maxOpsPerDay}</b> ops/day</span>
              <span className="cap">breaker <b>{grant.caps.maxDrawdownPct}%</b></span>
            </div>

            <div className="grant-actions">
              <Link href="/" className="grant-btn" style={{ textAlign: "center", textDecoration: "none" }}>
                back to the dashboard
              </Link>
              <button
                className="copy-btn"
                style={{ padding: "10px 16px" }}
                onClick={() => {
                  setSwitching(true);
                  setMode("restore");
                  setError(null);
                }}
              >
                switch to another wallet
              </button>
              <button className="btn-kill" style={{ padding: "10px 16px" }} onClick={() => void onStop()}>
                stop this agent
              </button>
            </div>
            {error && <div className="grant-error mono">{error}</div>}
          </div>
        )}
      </main>
    </>
  );
}
