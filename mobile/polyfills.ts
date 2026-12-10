// polyfills.ts
//
// MUST be the first import of src/app/_layout.tsx, above every other import.
// What this file installs is load-bearing, and every failure here is a RUNTIME
// one — nothing below fails a build, which is what makes it dangerous:
//
//   - @noble/hashes (used by @scure/bip39 for the phrase and by SLIP-0010 key
//     derivation) encodes strings with `new TextEncoder()`, and some of the
//     libraries around it assume TextDecoder exists too. Hermes ships an encoder
//     but no decoder, so the codecs are installed here, once, up front.
//
//   - @noble/hashes snapshots `globalThis.crypto` into a module-level const on
//     first evaluation and never re-reads it. A getRandomValues polyfill
//     installed after the first noble import anywhere in the graph is therefore
//     permanently invisible, and generating a recovery phrase silently gets no
//     entropy.
//
// READ THE ORDER AS WRITTEN. The one `import` below is hoisted above the
// statements regardless of where it sits, so it is placed first to match. The
// text codecs are installed with `require` inside a function precisely so their
// timing is controllable rather than hoisted — see installTextCodecs.

// crypto.getRandomValues. React Native installs no `crypto` global at all.
// Needed for PHRASE GENERATION only — ed25519 signing and SLIP-0010 derivation
// are deterministic and consume no entropy. Independent of the codecs below.
import "react-native-get-random-values";
import { installTextCodecs } from "./textCodecs";

// TextEncoder / TextDecoder. The whole reason this is a function call and not a
// bare import lives in textCodecs.ts — read it before touching this line. Short
// version: the shim self-disables on Hermes, which is how 0.1.0 shipped a build
// that crashed on launch on every Android device and was perfect on web.
installTextCodecs();

// btoa / atob. Native in Hermes, so this branch is dead on-device; it exists so
// a JSC or web target still has them for anything that serializes to base64.
// `base-64` is installed rather than left as a
// bare require inside a dead branch: Metro resolves require() statically, so an
// uninstalled module fails the BUILD even on a code path that never runs.
if (typeof globalThis.btoa !== "function") {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const b64 = require("base-64");
  globalThis.btoa = b64.encode;
  globalThis.atob = b64.decode;
}

// Fail loudly at startup rather than at grant time if any of the above ever
// regresses. A missing global surfaces here as one obvious crash on launch,
// instead of as a mysterious failure the first time a user signs something.
//
// This is not theoretical: 0.1.0 shipped with TextDecoder missing and every
// Android install died right here, on this line, before any app code ran.
for (const k of ["TextEncoder", "TextDecoder", "btoa", "atob"] as const) {
  if (typeof (globalThis as Record<string, unknown>)[k] !== "function") {
    throw new Error(`polyfills.ts: missing global ${k}`);
  }
}
if (typeof globalThis.crypto?.getRandomValues !== "function") {
  throw new Error("polyfills.ts: missing crypto.getRandomValues");
}
