"use client";

import { useState } from "react";
import { shortAddr } from "@/lib/format";
import { KeyExport } from "./KeyExport";

/**
 * "Get my money out" — on Solana that is exporting the agent's key.
 *
 * The agent wallet is a plain keypair: import its secret key into Phantom or
 * Solflare and the SOL, USDC and every token are right there — no sweep
 * transaction, no bundler, nothing to deploy. Works after a kill switch too,
 * because the key is archived (never deleted) when an agent is killed.
 */

interface Ctx {
  hasStoredKey: boolean;
  wallet?: string;
  chainId?: number;
  explorerUrl?: string;
  archived?: { wallet: string; chainId: number }[];
}

export function RecoverPanel() {
  const [open, setOpen] = useState(false);
  const [ctx, setCtx] = useState<Ctx | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  async function expand() {
    setOpen(true);
    if (ctx || loading) return;
    setLoading(true);
    try {
      const r = await fetch("/api/recover", { cache: "no-store" });
      setCtx((await r.json()) as Ctx);
      setFailed(false);
    } catch {
      setFailed(true);
    }
    setLoading(false);
  }

  return (
    <div className="panel recover-panel">
      <div className="section-title">recover funds</div>

      {!open ? (
        <>
          <p className="recover-sub">
            Your agent&apos;s wallet is a plain Solana keypair. Export its key and import it into
            Phantom or Solflare to move the funds yourself — anytime, even after a kill switch.
          </p>
          <button className="recover-btn" onClick={() => void expand()}>
            🔑 get my funds out
          </button>
        </>
      ) : loading ? (
        <p className="recover-sub">reading your wallets…</p>
      ) : failed || !ctx ? (
        <p className="recover-err mono">couldn&apos;t reach the recovery service.</p>
      ) : (
        <>
          {ctx.hasStoredKey && ctx.wallet ? (
            <>
              <p className="recover-sub">
                active agent wallet{" "}
                {ctx.explorerUrl ? (
                  <a className="mono" href={ctx.explorerUrl} target="_blank" rel="noreferrer">
                    {shortAddr(ctx.wallet)} ↗
                  </a>
                ) : (
                  <span className="mono">{shortAddr(ctx.wallet)}</span>
                )}
              </p>
              <KeyExport />
            </>
          ) : (
            <p className="recover-sub">No active agent on this machine.</p>
          )}

          {(ctx.archived ?? []).length > 0 && (
            <>
              <p className="recover-sub" style={{ marginTop: 14 }}>
                Archived wallets (killed or replaced) — their keys are still on this machine:
              </p>
              {ctx.archived!.map((a) => (
                <div key={a.wallet} style={{ marginBottom: 10 }}>
                  <p className="recover-sub mono">
                    {shortAddr(a.wallet)} · {a.chainId === 103 ? "devnet" : "mainnet"}
                  </p>
                  <KeyExport wallet={a.wallet} buttonLabel="🔑 export this wallet's key" />
                </div>
              ))}
            </>
          )}

          <p className="recover-note">
            The key is read from <span className="mono">~/.warden</span> on this machine and shown
            only after you enter a code from the terminal. Moving funds is then done in your own
            wallet — warden never sends them for you.
          </p>
        </>
      )}
    </div>
  );
}
