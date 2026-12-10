import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Watch it trade",
  description: "Live trade watching for a Solana wallet — coming soon.",
};

export default function Watch() {
  return (
    <section className="watch-page">
      <div className="wrap">
        <div className="section-head">
          <div className="tag" data-reveal="fade"><span className="n">—</span> coming soon</div>
          <h1 data-reveal="mask">Watch it trade.</h1>
          <p className="watch-lede" data-reveal="up">
            Every live trade warden makes is a public Solana transaction — anyone can already
            verify it in Solscan today. This page, a live in-browser tape of any wallet, is being
            rebuilt for Solana and isn&apos;t ready yet. Paper-mode trades are simulated and never
            appear on-chain.
          </p>
        </div>
        <div className="watch-notes">
          <h3>Want to check a trade right now?</h3>
          <p>
            Your dashboard links the agent&apos;s wallet straight to Solscan — that works today,
            no need to wait on this page. See <Link className="link" href="/docs#wallet">the wallet docs</Link>.
          </p>
        </div>
      </div>
    </section>
  );
}
