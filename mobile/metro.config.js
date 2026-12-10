const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);

/**
 * Share packages/core with the rest of the repo instead of copying it.
 *
 * The grant screen needs the REAL token registry, the real cap helpers and the
 * real `buildWall`. Re-typing those into the app would create a second source of
 * truth for the numbers that decide what the agent's wallet is allowed to spend —
 * and the copy would drift silently, because nothing would fail when it did.
 * Aliasing means the phone and the worker are provably reading the same
 * constants.
 *
 * Safe to bundle: packages/core is plain TypeScript with no node built-ins and no
 * third-party imports (no fs, no path, no @solana/web3.js) — checked before wiring
 * this up.
 *
 * watchFolders is required as well as the alias: Metro refuses to resolve files
 * outside the project root without it.
 */
const CORE = path.resolve(__dirname, "..", "packages", "core");
config.watchFolders = [...(config.watchFolders ?? []), CORE];
config.resolver.extraNodeModules = {
  ...config.resolver.extraNodeModules,
  "@warden/core": path.join(CORE, "src"),
};

/**
 * mobile/node_modules is listed FIRST so the app's pinned versions win. That
 * matters: the repo root carries other copies of @noble/curves and @noble/hashes,
 * and silently bundling those instead of the app's pinned ones would reintroduce
 * duplicate curve code and a second getRandomValues snapshot.
 *
 * The Solana key path (src/crypto/mnemonic.ts) is pure JS — @noble/curves,
 * @noble/hashes, @scure/bip39, @scure/base — so there is nothing to stub. If you
 * ever need @solana/web3.js in the app, expect to add buffer / crypto shims and
 * a Metro resolver rule first: its Node-flavoured entry points do not bundle
 * as-is.
 */
config.resolver.nodeModulesPaths = [
  path.resolve(__dirname, "node_modules"),
  path.resolve(__dirname, "..", "node_modules"),
];

module.exports = config;
