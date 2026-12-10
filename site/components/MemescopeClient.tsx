import { Icon } from "@/components/Icon";
import { EXPLORER, REGISTRY } from "@/lib/chain";

/**
 * A static view of warden's curated token registry. There is no live launch
 * feed on this page yet — it makes no network calls — so it shows what the
 * agent can trade today, with explorer links to verify each mint.
 */
export function MemescopeClient() {
  return (
    <>
      <div className="scope-status">
        {REGISTRY.length} registry tokens · plus SOL, with USDC as cash
      </div>
      <ul className="scope">
        {REGISTRY.map((t) => (
          <li key={t.mint} className="scope-row">
            <div className="scope-sym">
              {t.symbol}
              <span className="scope-pair">/USDC</span>
            </div>
            <div className="scope-age">{t.name}</div>
            <a className="scope-addr" href={`${EXPLORER}/token/${t.mint}`} target="_blank" rel="noreferrer">
              {t.mint.slice(0, 6)}…{t.mint.slice(-6)}
            </a>
            <a className="scope-link" href={`https://dexscreener.com/solana/${t.mint}`} target="_blank" rel="noreferrer">
              market <Icon name="arrow" size={12} />
            </a>
          </li>
        ))}
      </ul>
    </>
  );
}
