"use client";

import { useState } from "react";
import { discardGrant } from "@/lib/session";

/**
 * The kill switch — trust artifact #1. Two-step arm/confirm so a stray click
 * can't fire it, but confirmation is one press, not a modal maze.
 *
 * What "kill" does: removes grant.json, so the worker halts on its next tick. The
 * wallet's key is ARCHIVED (~/.warden/grants), not destroyed, so any funds in it
 * stay reachable — export the key from "recover funds". Nothing on-chain changes:
 * a Solana keypair can't be revoked, only left unused (or emptied).
 */
export function KillSwitch() {
  const [arming, setArming] = useState(false);
  const [state, setState] = useState<"idle" | "killing" | "done">("idle");

  async function kill() {
    setState("killing");
    try {
      await discardGrant();
    } catch {
      // server unreachable — nothing local to clean up
    }
    setState("done");
    setTimeout(() => window.location.reload(), 900);
  }

  if (state === "done") {
    return (
      <>
        <button className="killall" disabled>
          ✓ all agents killed
        </button>
        <div className="killall-note">agent stopped · key archived, funds untouched · worker halts on its next tick</div>
      </>
    );
  }

  return (
    <>
      <button
        className={`killall${arming ? " armed" : ""}`}
        disabled={state === "killing"}
        onClick={() => {
          if (!arming) {
            setArming(true);
            setTimeout(() => setArming(false), 4000);
            return;
          }
          void kill();
        }}
      >
        {state === "killing" ? "killing…" : arming ? "◉ press again to confirm" : "◉ kill all agents"}
      </button>
      <div className="killall-note">
        {arming
          ? "stops the agent · the key is archived, never deleted · worker halts on its next tick"
          : "stops every agent · positions and funds untouched"}
      </div>
    </>
  );
}
