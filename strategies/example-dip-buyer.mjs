/**
 * Example strategy — copy me and make me yours:
 *
 *   warden strategy new my-bot       # scaffolds ~/.warden/strategies/my-bot.mjs
 *   # edit it, pick "my-bot" in /settings (or `warden onboard`) — done
 *
 * The contract: default-export { name, tick(snapshot, ctx) }. Every tick
 * (~60s) you get the world and return an array of intents — what you WANT.
 * You never execute anything:
 *
 *   your intents → shape validation → policy wall (per-trade cap, daily cap,
 *   ops cap, drawdown breaker, allowlists) → paper fill, or (live only) quote →
 *   transaction inspection → simulation → sign. The caps are enforced by
 *   warden's worker, NOT on-chain: a strategy file is plain Node code that can
 *   read ~/.warden/grant.json, so only run strategies you have read.
 *
 * No imports needed — `ctx` injects the verified registry:
 *   ctx.tokenBySymbol.SOL          token mint by symbol (base58, case-sensitive)
 *   ctx.CASH.USDC                  the cash leg (Circle USDC, 6 decimals)
 *   ctx.JUPITER.programId          the policy's one approved swap target
 *   ctx.usdg(25)                   25 → 25_000_000n (a 6dp dollar figure)
 *
 * snapshot fields:
 *   cashUsdg                       bigint, USDC at 6dp
 *   holdings                       Map<symbol, { token, rawBalance(token's own decimals), valueUsdg(6dp), priceStale }>
 *   prices                         Map<symbol, { price(12dp USD), stale, source }>
 *   pausedTokens, staleFeeds       Set — tokens/symbols to leave alone
 *   networkUp                      boolean — false when the RPC/price feed is unhealthy; stand down
 *   spendHeadroomUsdg              bigint — what's left of today's cap; size to it
 *   perTradeCapUsdg                bigint — the ceiling for a single swap
 *
 * Edits hot-reload on the next tick. A thrown error or malformed intent just
 * skips the tick with the reason in the activity feed.
 */

const WATCHED = "SOL"; // pick any symbol in TRADEABLE_SYMBOLS (packages/core/src/tokens.ts)
const DIP_BPS = 200n; // buy 2% under the slow reference price
const state = { referencePrice: 0n }; // survives between ticks (not restarts)

export default {
  name: "example-dip-buyer",

  /**
   * @param {object} snap  market + account snapshot (see header)
   * @param {object} ctx   injected registry + helpers (see header)
   * @returns {Array}      intents; [] = do nothing this tick
   */
  tick(snap, ctx) {
    if (!snap.networkUp) return [];

    const token = ctx.tokenBySymbol[WATCHED];
    if (!token || snap.pausedTokens.has(token)) return []; // mints are case-sensitive: no toLowerCase()

    const price = snap.prices.get(WATCHED);
    if (!price || price.stale) return []; // no fresh reference → no opinion

    // Slow EMA-ish reference: 95% old, 5% new.
    state.referencePrice =
      state.referencePrice === 0n
        ? price.price
        : (state.referencePrice * 95n + price.price * 5n) / 100n;

    const clip = ctx.usdg(10); // 10 USDC per buy
    if (clip > snap.perTradeCapUsdg || clip > snap.spendHeadroomUsdg) return []; // the wall would refuse it anyway
    const dipLine = (state.referencePrice * (10000n - DIP_BPS)) / 10000n;
    if (price.price >= dipLine) return []; // not a dip
    if (snap.cashUsdg < clip) return []; // can't afford the clip

    return [
      {
        kind: "swap",
        target: ctx.JUPITER.programId,
        sellToken: ctx.CASH.USDC, // buying: sell USDC…
        buyToken: token, // …for the token
        sellAmountRaw: clip, // raw units of sellToken (USDC = 6dp)
        notionalUsdg: clip, // what the policy caps judge
      },
    ];

    // Other intents you can return:
    //   sell everything:  { kind: "swap", target: ctx.JUPITER.programId,
    //                       sellToken: token, buyToken: ctx.CASH.USDC,
    //                       sellAmountRaw: snap.holdings.get(WATCHED).rawBalance,
    //                       notionalUsdg: snap.holdings.get(WATCHED).valueUsdg }
    // tick may be async (return a Promise) if you fetch external signals.
  },
};
