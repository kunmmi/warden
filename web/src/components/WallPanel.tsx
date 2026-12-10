"use client";

import { useEffect, useState } from "react";
import { explorerAddressUrl } from "@warden/core";
import type { WallCase, WallInfo } from "@/app/api/wall/route";
import { shortAddr } from "@/lib/format";

/**
 * The trust layer, made first-class: the grant's caps and addresses with
 * explorer links, plus a "prove the wall" button that fires malicious intents
 * through the worker's own policy code and shows each one bouncing. Hidden until
 * a grant exists.
 *
 * Says plainly what the wall IS on Solana: the worker's policy layer, not an
 * on-chain contract.
 */
export function WallPanel() {
  const [info, setInfo] = useState<WallInfo | null>(null);
  const [cases, setCases] = useState<WallCase[] | null>(null);
  const [proving, setProving] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const r = await fetch("/api/wall");
        if (alive && r.ok) setInfo((await r.json()) as WallInfo);
      } catch {
        /* keep last */
      }
    };
    load();
    const id = setInterval(load, 60_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  if (!info?.armed || !info.caps || !info.wallet) return null;

  const link = (a: string) => explorerAddressUrl(info.chainId!, a);
  const daysLeft = Math.max(0, Math.ceil((info.expiresAt! - Date.now() / 1000) / 86_400));

  async function prove() {
    setProving(true);
    try {
      const r = await fetch("/api/wall", { method: "POST" });
      if (r.ok) setCases(((await r.json()) as { cases: WallCase[] }).cases);
    } catch {
      /* leave as-is; button re-enables */
    }
    setProving(false);
  }

  return (
    <div className="panel wall-panel">
      <div className="section-title">the wall</div>
      <p className="wall-sub">
        These caps are enforced by warden&apos;s <b>policy layer</b> on this machine, before anything
        is signed — <b>not by the chain</b>. A plain Solana keypair has no on-chain spending rules, so
        the hard limit on what the agent can lose is <b>what you funded the wallet with</b> (on{" "}
        <b>{info.chainName}</b>). Fund only what you can afford to lose.
      </p>

      <div className="wall-caps mono">
        <span className="cap">max <b>{info.caps.perTradeUsdg} USDC</b>/trade</span>
        <span className="cap"><b>{info.caps.dailyUsdg} USDC</b>/day</span>
        <span className="cap"><b>{info.caps.maxOpsPerDay}</b> ops/day</span>
        <span className="cap">breaker <b>{info.caps.maxDrawdownPct}%</b></span>
        <span className="cap">grant expires in <b>{daysLeft}d</b></span>
      </div>

      <div className="wall-addrs mono">
        <a href={link(info.wallet)} target="_blank" rel="noreferrer" title={info.wallet}>
          agent wallet {shortAddr(info.wallet)} ↗
        </a>
        {(info.withdrawalAddresses ?? []).length === 0 ? (
          <span className="dim">no withdrawal addresses — the agent can&apos;t send funds out</span>
        ) : (
          info.withdrawalAddresses!.map((w) => (
            <a key={w} href={link(w)} target="_blank" rel="noreferrer" title={w}>
              may send to {shortAddr(w)} ↗
            </a>
          ))
        )}
      </div>

      <button className="wall-prove" onClick={() => void prove()} disabled={proving}>
        {proving ? "loosing arrows at the wall…" : cases ? "prove it again" : "🛡 prove the wall"}
      </button>

      {cases && (
        <div className="wall-cases">
          {cases.map((c) => (
            <div key={c.attempt} className={`wall-case ${c.held ? "held" : "breach"}`}>
              <span className={`wall-verdict mono ${c.ok ? "ok" : "no"}`}>
                {c.held ? (c.ok ? "✓ approved" : `✗ ${c.rule}`) : "⚠ BREACH"}
              </span>
              <span className="wall-attempt">{c.attempt}</span>
            </div>
          ))}
          <p className="wall-note">
            Each attempt just ran through <code>worker/src/policy.ts</code> — the same deterministic
            policy the worker applies to every intent, using your grant&apos;s real caps. Nothing was
            signed and nothing touched the chain. This shows the <b>worker</b> refusing bad intents;
            it is not an on-chain guarantee — if the worker process itself were compromised, only the
            amount in the wallet would limit the damage.
          </p>
        </div>
      )}
    </div>
  );
}
