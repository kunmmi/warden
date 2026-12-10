"use client";

import { useEffect, useState } from "react";
import type { ChainInfo } from "@/app/api/chain/route";

/** Slot + recent priority fee, read through the dashboard's own server (keeps RPC keys off the page). */
export function ChainStats() {
  const [slot, setSlot] = useState<string>("—");
  const [fee, setFee] = useState<string>("—");

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const r = await fetch("/api/chain", { cache: "no-store" });
        if (!r.ok) return;
        const j = (await r.json()) as ChainInfo;
        if (!alive) return;
        if (j.slot !== null) setSlot(j.slot.toLocaleString("en-US"));
        if (j.priorityFeeMicroLamports !== null) setFee(`${j.priorityFeeMicroLamports.toLocaleString("en-US")} µ◎/CU`);
      } catch {
        /* keep the last reading */
      }
    };
    void tick();
    const id = setInterval(tick, 15_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  return (
    <div className="topstats">
      <span>
        slot <b>{slot}</b>
      </span>
      <span title="median recent prioritization fee, micro-lamports per compute unit">
        prio fee <b>{fee}</b>
      </span>
    </div>
  );
}
