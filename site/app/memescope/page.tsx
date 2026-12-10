import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Memescope",
  description: "New Solana token launches, newest first — coming soon.",
};

export default function Memescope() {
  return (
    <section className="scope-page">
      <div className="wrap">
        <div className="section-head">
          <div className="tag" data-reveal="fade"><span className="n">—</span> coming soon</div>
          <h1 data-reveal="mask">What just launched.</h1>
          <p className="watch-lede" data-reveal="up">
            A live feed of newly listed Solana tokens, sourced from DexScreener. This page is being
            rebuilt for Solana and isn&apos;t ready yet. Until then, the agent trades a curated
            registry — SOL, JUP, JTO, BONK, WIF and PYTH — plus any mint you add yourself.
          </p>
        </div>
      </div>
    </section>
  );
}
