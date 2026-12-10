"use client";

import { useEffect, useState } from "react";
import type { ChainInfo } from "@/app/api/chain/route";

/**
 * Honest statusbar: chain health comes from the configured Solana RPC (getSlot +
 * getHealth, via the dashboard's own server so keys never reach the page).
 * "checking" until the first read lands. The live-trading flag is the owner's
 * master switch — OFF means nothing is ever signed, whatever the wallet holds.
 */
export function Statusbar() {
  const [chain, setChain] = useState<"checking" | "up" | "lagging" | "down">("checking");
  const [live, setLive] = useState<boolean | null>(null);
  const [version, setVersion] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/version")
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { version?: string } | null) => j?.version && setVersion(j.version))
      .catch(() => {});
  }, []);

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const res = await fetch("/api/chain", { cache: "no-store" });
        const j = (await res.json()) as ChainInfo;
        if (!alive) return;
        setLive(j.liveTradingEnabled);
        setChain(!j.ok ? "down" : j.healthy === false ? "lagging" : "up");
      } catch {
        if (alive) setChain("down");
      }
    };
    void tick();
    const id = setInterval(tick, 30_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  return (
    <footer className="statusbar">
      <span className={chain === "up" ? "live" : chain === "checking" ? "dim" : "err"}>● solana rpc {chain}</span>
      <span>pricing: DexScreener, cross-checked against Jupiter · execution: Jupiter</span>
      <span className={live ? "err" : "dim"}>
        {live === null ? "live trading …" : live ? "🔴 live trading ON" : "live trading OFF"}
      </span>
      <span>every swap is quoted and simulated before it is signed</span>
      <span>{version && <span className="dim">v{version}</span>}</span>
    </footer>
  );
}
