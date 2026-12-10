"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { SOLANA_DEVNET, explorerAddressUrl } from "@warden/core";
import type { AgentStatus } from "@/app/api/grants/route";
import type { FeedResponse } from "@/app/api/feed/route";
import { discardGrant } from "@/lib/session";
import { fmtQty, lamportsToSol, shortAddr, usdcToNumber } from "@/lib/format";
import { DemoBand } from "./DemoBand";
import { LogoMark } from "./Logo";

const DEMO_KEY = "warden.demo.v1";

function EquitySparkline({ points }: { points: number[] }) {
  if (points.length < 2) return null;
  const w = 96;
  const h = 28;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  const step = w / (points.length - 1);
  const up = points[points.length - 1]! >= points[0]!;
  const path = points
    .map((v, i) => `${(i * step).toFixed(1)},${(h - ((v - min) / span) * h).toFixed(1)}`)
    .join(" ");
  return (
    <svg className="sparkline" width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden>
      <polyline className={up ? "up" : "down"} points={path} />
    </svg>
  );
}

function countdown(expiresAt: number): string {
  const s = expiresAt - Math.floor(Date.now() / 1000);
  if (s <= 0) return "expired";
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  return d > 0 ? `${d}d ${h}h` : `${h}h ${Math.floor((s % 3600) / 60)}m`;
}

export function BandSection() {
  const [status, setStatus] = useState<AgentStatus | null>(null);
  const [feed, setFeed] = useState<FeedResponse | null>(null);
  const [demo, setDemo] = useState(false);

  useEffect(() => {
    setDemo(localStorage.getItem(DEMO_KEY) === "1");
  }, []);

  function setDemoMode(on: boolean) {
    if (on) localStorage.setItem(DEMO_KEY, "1");
    else localStorage.removeItem(DEMO_KEY);
    setDemo(on);
  }

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const [gRes, fRes] = await Promise.all([fetch("/api/grants"), fetch("/api/feed")]);
        if (!alive) return;
        if (gRes.ok) setStatus((await gRes.json()) as AgentStatus);
        if (fRes.ok) setFeed((await fRes.json()) as FeedResponse);
      } catch {
        // dashboard stays on last known state
      }
    };
    load();
    const id = setInterval(load, 30_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  async function discard() {
    await discardGrant().catch(() => {});
    setStatus({ exists: false });
  }

  if (status === null) {
    return <div className="market-empty mono">loading your agent…</div>;
  }

  if (!status.exists || !status.grant) {
    if (demo) return <DemoBand onExit={() => setDemoMode(false)} />;
    return (
      <div className="empty-state">
        <div className="empty-sigil"><LogoMark size={56} /></div>
        <div className="empty-title mono">Let&apos;s set up your trading agent</div>
        <p className="empty-sub">Three steps. It starts trading on paper right away — no money needed.</p>

        <ol className="start-steps">
          <li>
            <span className="start-n">1</span>
            <div>
              <b>Create your agent&apos;s wallet.</b> warden generates a fresh Solana keypair on this
              machine — nothing to connect, no sign-up. You set the spending limits and back up the key.
            </div>
          </li>
          <li>
            <span className="start-n">2</span>
            <div>
              <b>It starts trading on paper — instantly.</b> Real market prices, pretend money. Watch
              your agent work before risking a cent. Live trading is <b>OFF</b> until you flip it.
            </div>
          </li>
          <li>
            <span className="start-n">3</span>
            <div>
              <b>Go live when you&apos;re ready.</b> That means a <b>mainnet</b> wallet funded with a
              little SOL (fees) and some USDC (trading capital), plus the live-trading switch in
              Settings. The most it can ever lose is what you send it — fund only what you can afford
              to lose. A devnet wallet stays practice.
            </div>
          </li>
        </ol>

        <div className="empty-actions">
          <Link href="/grant" className="grant-btn empty-cta">
            Create my agent →
          </Link>
          <button className="demo-btn mono" onClick={() => setDemoMode(true)}>
            ⚡ or watch a 5-second demo first — nothing real
          </button>
        </div>
      </div>
    );
  }

  const g = status.grant;
  const now = Math.floor(Date.now() / 1000);
  const expired = now >= g.expiresAt;
  const workerAlive = status.workerAliveAt != null && now - status.workerAliveAt < 90;
  const state = expired ? "expired" : workerAlive ? "active" : "armed";
  const paper = status.mode === "paper";
  const live = status.mode === "live";

  // In paper mode the paper book is the real ledger the worker writes each tick;
  // the wallet's own on-chain balances are shown separately so funding is visible.
  const lastEq = feed?.equity?.[feed.equity.length - 1];
  const bal = status.balances;
  const walletSol = bal ? lamportsToSol(bal.lamports) : null;
  const walletUsdc = bal ? usdcToNumber(bal.cashUsdg) : null;
  const cash = paper ? (lastEq?.cash_usdg ?? 0) : (walletUsdc ?? 0);

  // Devnet reality: Jupiter has no devnet market, so a devnet agent only ever
  // runs the paper book — whatever you send it.
  const devnet = g.chainId === SOLANA_DEVNET;
  // The paper book only exists once the worker has written its first equity row.
  const paperPending = paper && !lastEq;

  return (
    <div className={`agent-card real ${state === "active" ? "active" : state === "expired" ? "paused" : "armed"}`}>
      {status.exists && !workerAlive && (
        <div className="worker-down mono">
          ● worker not running — nothing trades until you run <b>warden start</b>
        </div>
      )}

      <div className="agent-head">
        <div className="agent-sigil">🛡</div>
        <div>
          <div className="agent-name">
            {feed?.agent?.name ?? "Warden"}
            {paper && <span className="paper-badge mono">📜 PAPER</span>}
            {live && (
              <span className="paper-badge mono" style={{ color: "var(--red)", borderColor: "var(--red)" }}>
                🔴 LIVE
              </span>
            )}
          </div>
          <div className="agent-strategy">
            {feed?.agent
              ? `${feed.agent.strategy} · ${feed.agent.basket.join(" ")}`
              : "…"}{" "}
            · {devnet ? "devnet" : "mainnet"}
          </div>
        </div>
        <div className="agent-status">
          <span className="status-dot" />
          {state}
        </div>
      </div>

      {paper && (
        <div className="paper-note mono">
          fills simulate at live market prices · nothing signs · live trading is a separate,
          deliberate switch in <Link href="/settings">settings</Link>
        </div>
      )}

      {devnet && (
        <div className="paper-note mono">
          devnet = <b>practice</b>. Jupiter has no devnet market, so this agent only ever runs the
          paper book — even with live trading on. For real trades, create a <b>mainnet</b> wallet and
          fund it.
        </div>
      )}

      {status.balancesError && (
        <div className="worker-down mono">● couldn&apos;t read the wallet&apos;s balances ({status.balancesError}) — not zero, just unknown</div>
      )}

      <div className="real-balances mono">
        {paperPending ? (
          <span className="dim">paper book opens on the first tick</span>
        ) : (
          <span>
            <b>{cash.toFixed(2)}</b> {paper ? "USDC paper cash" : "USDC cash"}
          </span>
        )}
        {walletSol !== null && walletUsdc !== null && (
          <span className={paper ? "dim" : undefined} title="what the wallet actually holds on-chain">
            wallet: <b>{walletSol.toFixed(4)}</b> SOL{paper ? ` · ${walletUsdc.toFixed(2)} USDC` : ""}
          </span>
        )}
        {(() => {
          const series = (feed?.equity ?? []).map((p) => p.equity_usdg);
          if (series.length < 2) {
            return <span className="dim">P&amp;L — no history yet</span>;
          }
          const delta = series[series.length - 1]! - series[0]!;
          return (
            <span style={{ display: "flex", alignItems: "center", gap: 8, marginLeft: "auto" }}>
              <b className={delta >= 0 ? "up" : "down"} style={{ color: delta >= 0 ? "var(--green)" : "var(--red)" }}>
                {delta >= 0 ? "+" : "−"}${Math.abs(delta).toFixed(2)}
              </b>
              <EquitySparkline points={series} />
            </span>
          );
        })()}
      </div>

      {(feed?.positions ?? []).length > 0 && (
        <div className="positions mono">
          {feed!.positions.map((p) => {
            return (
              <span key={p.symbol} className="position">
                <b>{p.qty === null ? "?" : fmtQty(p.qty)}</b> {p.symbol}
                <span className="dim">
                  {" "}
                  ${p.value_usdg.toFixed(2)}
                  {p.price_stale ? " · px stale" : ""}
                  {/* Say which source valued it — DexScreener is the primary, Jupiter the cross-check. */}
                  <span
                    className="px-pool"
                    title="valued from the deepest DexScreener pool (cross-checked against Jupiter) — it passed the depth and divergence checks"
                  >
                    {" "}
                    · px {p.price_source}
                  </span>
                </span>
              </span>
            );
          })}
        </div>
      )}

      <div className="caps">
        <span className="cap">max <b>{g.caps.perTradeUsdg} USDC</b>/trade</span>
        <span className="cap"><b>{g.caps.dailyUsdg} USDC</b>/day</span>
        <span className="cap"><b>{g.caps.maxOpsPerDay}</b> ops/day</span>
        <span className="cap">breaker <b>{g.caps.maxDrawdownPct}%</b></span>
        <span className="cap">grant expires in <b>{countdown(g.expiresAt)}</b></span>
        {feed?.financials && feed.financials.hwm_usdg > 0 && (
          <span className="cap">
            hwm <b>{feed.financials.hwm_usdg.toFixed(2)}</b> · fee accrued{" "}
            <b>{feed.financials.accrued_fee_usdg.toFixed(2)} USDC</b>
          </span>
        )}
      </div>

      <div className="real-meta mono">
        <a href={explorerAddressUrl(g.chainId, g.wallet)} target="_blank" rel="noreferrer" title={g.wallet}>
          agent wallet {shortAddr(g.wallet)}
        </a>
        {(g.withdrawalAddresses ?? []).length > 0 && (
          <span className="dim">
            {g.withdrawalAddresses!.length} withdrawal address{g.withdrawalAddresses!.length === 1 ? "" : "es"} registered
          </span>
        )}
      </div>

      {state === "armed" && (
        <div className="real-hint mono">
          grant armed — run <b>warden start</b> to go active. To trade live, fund the wallet and turn on
          live trading in <Link href="/settings">settings</Link>.
        </div>
      )}

      <div className="agent-actions">
        <button className="btn-kill" onClick={discard}>
          stop this agent (key stays archived)
        </button>
      </div>
    </div>
  );
}
