"use client";

import { useEffect, useState } from "react";
import { SOLANA_MAINNET, explorerTxUrl } from "@warden/core";
import type { AgentStatus } from "@/app/api/grants/route";
import type { FeedResponse, TradeRecord } from "@/app/api/feed/route";

function describe(t: TradeRecord): string {
  const usd = `$${t.amount_usdg.toFixed(2)}`;
  if (t.kind === "swap") return `${usd} ${t.sell_symbol ?? "—"} → ${t.buy_symbol ?? "—"}`;
  if (t.kind === "transfer") return `${usd} USDC → withdrawal address`;
  return t.kind;
}

export function TradesPanel() {
  const [status, setStatus] = useState<AgentStatus | null>(null);
  const [trades, setTrades] = useState<TradeRecord[]>([]);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const [gRes, fRes] = await Promise.all([fetch("/api/grants"), fetch("/api/feed")]);
        if (!alive) return;
        if (gRes.ok) setStatus((await gRes.json()) as AgentStatus);
        if (fRes.ok) setTrades(((await fRes.json()) as FeedResponse).trades ?? []);
      } catch {
        /* keep last state */
      }
    };
    void load();
    const id = setInterval(load, 30_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  // No grant or nothing recorded → nothing to show; the feed panel covers status.
  if (!status?.exists || trades.length === 0) return null;
  const chainId = status.grant?.chainId ?? SOLANA_MAINNET;

  return (
    <>
      <div className="section-title market-title">trade record · every attempt, quoted and simulated first</div>
      <table className="market trades">
        <thead>
          <tr>
            <th>time</th>
            <th>trade</th>
            <th>status</th>
            <th>quote receipt</th>
            <th>on-chain proof</th>
          </tr>
        </thead>
        <tbody>
          {trades.map((t, i) => (
            <tr key={i}>
              <td className="mono dim">
                {new Date(t.created_at + "Z").toLocaleTimeString([], { hour12: false })}
              </td>
              <td className="mono">{describe(t)}</td>
              <td className="mono">
                {t.status === "landed" && <span className="ok">landed</span>}
                {t.status === "paper" && <span className="paper-chip">📜 paper</span>}
                {t.status === "reverted" && (
                  <span className="err" title={t.reject_rule ?? undefined}>
                    {t.reject_rule ? t.reject_rule.slice(0, 44) : "failed"}
                  </span>
                )}
                {t.status === "rejected" && (
                  <span className="warn">rejected · {t.reject_rule ?? "policy"}</span>
                )}
              </td>
              <td className="mono dim">{t.receipt ?? "—"}</td>
              <td className="mono">
                {t.tx_hash ? (
                  <a
                    className="tx-proof"
                    href={explorerTxUrl(chainId, t.tx_hash)}
                    target="_blank"
                    rel="noreferrer"
                    title={t.tx_hash}
                  >
                    proof ↗
                  </a>
                ) : (
                  "—"
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
