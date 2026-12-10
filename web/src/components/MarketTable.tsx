"use client";

import { useEffect, useState } from "react";
import type { MarketData, MarketToken } from "@/lib/market";
import { fmtUsdPrice } from "@/lib/format";

function fmtCompact(n: number | null): string {
  if (n === null) return "—";
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return n.toFixed(0);
}

function age(updatedAt: number | null, now: number): string {
  if (updatedAt === null) return "—";
  const s = Math.max(0, now - updatedAt);
  if (s < 90) return `${s}s`;
  if (s < 5400) return `${Math.round(s / 60)}m`;
  return `${Math.round(s / 3600)}h`;
}

/** Thin pool, divergence and "no market" are different refusals — say which. */
function status(t: MarketToken): { label: string; cls: string } {
  if (t.priceUsd !== null) return { label: "live", cls: "st-live" };
  const r = t.refusedReason ?? "";
  if (/depth|thin|floor/i.test(r)) return { label: "thin pool", cls: "st-paused" };
  if (/disagree|diverg/i.test(r)) return { label: "sources disagree", cls: "st-paused" };
  if (/no market/i.test(r)) return { label: "no market", cls: "st-nofeed" };
  return { label: "no price", cls: "st-nofeed" };
}

export function MarketTable() {
  const [data, setData] = useState<MarketData | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch("/api/market");
        if (!res.ok) throw new Error(String(res.status));
        const j = (await res.json()) as MarketData;
        if (alive) {
          setData(j);
          setError(false);
        }
      } catch {
        if (alive) setError(true);
      }
    };
    load();
    const id = setInterval(load, 30_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  if (!data) {
    return (
      <div className="market-empty mono">
        {error ? "market data unavailable — retrying…" : "loading the market…"}
      </div>
    );
  }

  const now = data.fetchedAt;

  return (
    <div className="market-wrap">
      <table className="market-table">
        <thead>
          <tr>
            <th>token</th>
            <th className="num">price</th>
            <th className="num">pool depth</th>
            <th className="num">age</th>
            <th>source</th>
            <th>status</th>
          </tr>
        </thead>
        <tbody>
          {data.tokens.map((t) => {
            const st = status(t);
            return (
              <tr key={t.address}>
                <td>
                  <span className="tok">
                    {/* No logo source wired in (see market.ts) — hidden until it 404s or is simply absent */}
                    <img
                      className="tok-logo"
                      src={t.logo ?? undefined}
                      alt=""
                      loading="lazy"
                      onError={(e) => ((e.target as HTMLImageElement).style.visibility = "hidden")}
                      style={t.logo ? undefined : { visibility: "hidden" }}
                    />
                    <b className="mono">{t.symbol}</b>
                    <span className="tok-name">{t.name}</span>
                    {t.kind === "custom" && <span className="tok-etf mono">yours</span>}
                  </span>
                </td>
                <td className="num mono">{t.priceUsd === null ? "—" : `${fmtUsdPrice(t.priceUsd)}`}</td>
                <td className="num mono">{t.liquidityUsd === null ? "—" : `${fmtCompact(t.liquidityUsd)}`}</td>
                <td className="num mono dim">{age(t.priceUpdatedAt, now)}</td>
                <td className="mono dim" title={t.detail ?? undefined}>
                  {t.source ?? "—"}
                </td>
                <td>
                  <span className={`st ${st.cls}`} title={t.refusedReason ?? t.detail ?? undefined}>
                    {st.label}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {data.failed && (
        <div className="market-empty mono">price sources unreachable right now — nothing below is priced.</div>
      )}
      {!data.failed && data.tokens.some((t) => t.priceUsd === null) && (
        <div className="dim mono" style={{ fontSize: 11, padding: "8px 2px" }}>
          A token is left unpriced (not guessed at) when its deepest pool holds under{" "}
          ${data.minLiquidityUsd.toLocaleString("en-US")}, or when DexScreener and Jupiter disagree.
          Hover a status for the exact reason.
        </div>
      )}
    </div>
  );
}
