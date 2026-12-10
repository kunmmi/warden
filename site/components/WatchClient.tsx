"use client";

import { useState } from "react";
import { Icon } from "@/components/Icon";
import { EXPLORER, isAddress } from "@/lib/chain";

/**
 * Opens a wallet in Solscan. There is no in-page tape yet: this page makes no
 * network calls, so the only honest thing it can do is validate the address
 * shape and link to the explorer, which already shows every token movement.
 * Base58 is case-sensitive, so the address is passed through untouched.
 */
export function WatchClient() {
  const [address, setAddress] = useState("");
  const [error, setError] = useState<string | null>(null);

  const go = () => {
    const a = address.trim();
    if (!isAddress(a)) {
      setError("That doesn't look like a Solana address — it should be 32–44 base58 characters.");
      return;
    }
    setError(null);
    window.open(`${EXPLORER}/account/${a}`, "_blank", "noreferrer");
  };

  return (
    <>
      <form
        className="watch-form"
        onSubmit={(e) => {
          e.preventDefault();
          go();
        }}
      >
        <input
          className="watch-input"
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          placeholder="Your agent's wallet address (base58)"
          spellCheck={false}
          aria-label="Solana wallet address to open in the explorer"
        />
        <button type="submit" className="btn btn-primary has-box">
          Open in Solscan <span className="box"><Icon name="arrow" size={15} /></span>
        </button>
      </form>
      {error && <p className="watch-error">{error}</p>}
      <p className="watch-foot">
        A paper-mode agent simulates its fills and never touches the chain, so it shows no transactions
        by design. A live agent&apos;s swaps appear in the explorer under its wallet address.
      </p>
    </>
  );
}
