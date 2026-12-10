"use client";

import { useState } from "react";
import { requestKeyExport, type KeyExport as KeyExportData } from "@/lib/session";

export function CopyBtn({ value, label = "copy" }: { value: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="copy-btn"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setDone(true);
          setTimeout(() => setDone(false), 1200);
        } catch {
          /* clipboard blocked — the user can select the text manually */
        }
      }}
    >
      {done ? "copied ✓" : label}
    </button>
  );
}

/**
 * The explicit "export key" action. Never runs on its own: the user clicks, the
 * server prints a one-time code in ITS terminal, the user types it back, and only
 * then does the secret key come over. The key lives in component state only —
 * never localStorage — and is dropped on "hide".
 */
export function KeyExport(props: {
  /** Export an archived wallet instead of the active one. */
  wallet?: string;
  buttonLabel?: string;
  /** Called once the key has actually been shown to the user. */
  onRevealed?: (data: KeyExportData) => void;
}) {
  const [phase, setPhase] = useState<"idle" | "code" | "shown">("idle");
  const [code, setCode] = useState("");
  const [data, setData] = useState<KeyExportData | null>(null);
  const [reveal, setReveal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function ask() {
    setBusy(true);
    setError(null);
    try {
      const r = await requestKeyExport({ wallet: props.wallet });
      if (r.confirmRequired) setPhase("code");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setBusy(false);
  }

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      const r = await requestKeyExport({ wallet: props.wallet, confirmCode: code.trim() });
      if (!r.confirmRequired) {
        setData(r);
        setPhase("shown");
        setCode("");
        props.onRevealed?.(r);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setBusy(false);
  }

  function hide() {
    setData(null);
    setReveal(false);
    setPhase("idle");
  }

  return (
    <div className="key-export">
      {phase === "idle" && (
        <button type="button" className="recover-btn" onClick={() => void ask()} disabled={busy}>
          {busy ? "asking…" : (props.buttonLabel ?? "🔑 export the agent key")}
        </button>
      )}

      {phase === "code" && (
        <>
          <p className="recover-warn">
            To prove you&apos;re at this machine, look at the terminal running{" "}
            <span className="mono">warden start</span> (or <span className="mono">npm run dev:web</span>)
            for a <b>6-digit code</b> and enter it below. It expires in 2 minutes and is never sent
            over the network.
          </p>
          <input
            className="recover-input mono"
            type="text"
            inputMode="numeric"
            placeholder="6-digit code from the terminal"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            autoComplete="off"
          />
          <button
            type="button"
            className="recover-btn go"
            onClick={() => void confirm()}
            disabled={busy || code.trim().length !== 6}
          >
            {busy ? "checking…" : "show the key →"}
          </button>
        </>
      )}

      {phase === "shown" && data && (
        <div className="key-box mono">
          <div className="key-row">
            <span className="rk">secret key (base58)</span>
            <span className="rv" style={{ wordBreak: "break-all" }}>
              {reveal ? data.secretKey : "•".repeat(44)}
            </span>
          </div>
          <div className="key-actions">
            <button type="button" className="copy-btn" onClick={() => setReveal((r) => !r)}>
              {reveal ? "hide" : "reveal"}
            </button>
            <CopyBtn value={data.secretKey} label="copy key" />
            <button type="button" className="copy-btn" onClick={hide}>
              done — forget it here
            </button>
          </div>
          <p className="recover-note" style={{ marginTop: 10 }}>
            <b>This key controls every token in the wallet.</b> Anyone who sees it can drain it. To
            use it: in <b>Phantom</b> → Add wallet → Import private key, or in <b>Solflare</b> →
            Add wallet → Import → Private key, then paste this string. Don&apos;t paste it into
            chat, email or a website.
          </p>
        </div>
      )}

      {error && <p className="recover-err mono">{error}</p>}
    </div>
  );
}
