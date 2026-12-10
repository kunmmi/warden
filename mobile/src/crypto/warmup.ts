import { ed25519 } from "@noble/curves/ed25519";

/**
 * Pre-build the ed25519 base-point table so the first key derivation isn't the
 * slow one.
 *
 * noble lazily builds a precompute table for the curve's base point on the first
 * scalar multiplication. Under Hermes, which has no JIT and reaches into C++ for
 * BigInt, that is noticeably slower than on desktop V8. Whatever the real number
 * turns out to be on device, it should not be paid while a user is watching a
 * button.
 *
 * The input is a fixed public constant, not a real key; only the side effect on
 * the cached table matters.
 *
 * Deliberately NOT imported from polyfills.ts: that file's import order is already
 * delicate, and putting a heavy module evaluation inside it invites someone to
 * "tidy" the imports and break entropy or TextDecoder as a side effect.
 *
 * setTimeout(0) rather than a bare call so it lands after the first paint, and the
 * try/catch is because a slow warm-up must never be the thing that stops the app
 * from starting — a cold curve is a performance problem, a throw is a dead app.
 */
export function warmCurve(): void {
  setTimeout(() => {
    try {
      ed25519.getPublicKey(new Uint8Array(32).fill(7));
    } catch {
      /* warm-up is best-effort by design */
    }
  }, 0);
}
