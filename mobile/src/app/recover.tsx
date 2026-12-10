import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { router } from "expo-router";
import { SOLANA_DERIVATION_PATH, agentFromMnemonic, secretKeyFromMnemonic, validateMnemonic } from "@/crypto/mnemonic";
import { forgetOwner, readOwner, writeOwner } from "@/crypto/keystore";
import { readGrant } from "@/crypto/grantStore";
import { addressUrl } from "@/net/chainlinks";
import { useBottomPad, useTopPad } from "@/ui/insets";
import { useNoScreenshots } from "@/ui/useNoScreenshots";
import { C } from "@/ui/tokens";

/**
 * Recovery — restore the key, then show or export it so you can move the funds.
 *
 * Reached when the keystore's marker survives but the secret does not, which on
 * Android means the OS destroyed the key because biometric enrolment changed. The
 * module catches that and returns null, indistinguishable from "nothing stored"
 * unless something else remembers — hence the marker. Without this screen the app
 * would decide "first run", generate a fresh key, and strand a funded wallet.
 *
 * THERE IS NO SWEEP BUTTON, ON PURPOSE. The agent wallet is a plain Solana
 * keypair — no smart account, no bundler — so "recovering" it means getting the
 * key (or the phrase) into a wallet you control and moving funds from there. This
 * phone has no Solana RPC client or transaction builder, and shipping one for the
 * single operation that moves EVERYTHING at once is the wrong place to be
 * inventive. The CLI does it too: `warden recover` sweeps the wallet from a
 * machine with the full toolchain.
 *
 * Exporting the key is a deliberate act: the screen says what it grants, and the
 * secret is only rendered after a second tap.
 */

type Stage = "restore" | "plan";

export default function Recover() {
  const topPad = useTopPad();
  const bottomPad = useBottomPad();

  // The restore stage holds a typed recovery phrase in a TextInput and previews
  // the address it derives, and the plan stage can display the secret key. Same
  // protection as the screens that display a phrase.
  useNoScreenshots("recover");
  const [stage, setStage] = useState<Stage>("restore");
  const [phrase, setPhrase] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [address, setAddress] = useState<string | null>(null);
  const [expected, setExpected] = useState<string | null>(null);
  const [chainId, setChainId] = useState<number | undefined>(undefined);
  const [secret, setSecret] = useState<string | null>(null);

  // If a grant is still on the device we know which wallet the phrase SHOULD
  // control, which turns "wrong phrase" into a clear mismatch before anything is
  // exported.
  useEffect(() => {
    void (async () => {
      const g = await readGrant();
      if (g) {
        setExpected(g.wallet);
        setChainId(g.chainId);
      }
      const owner = await readOwner();
      // Already holding a key? Skip straight to the wallet — this screen is also
      // reachable from settings for a deliberate export, not only after a loss.
      if (owner.state === "present") {
        try {
          setAddress(agentFromMnemonic(owner.mnemonic).address);
        } catch {
          setAddress(null);
        }
        setStage("plan");
      }
    })();
  }, []);

  const restore = useCallback(async () => {
    const check = validateMnemonic(phrase);
    if (!check.ok) {
      setError(check.reason);
      return;
    }
    setBusy(true);
    try {
      await writeOwner(check.mnemonic);
      setAddress(agentFromMnemonic(check.mnemonic).address);
      setPhrase("");
      setError(null);
      setStage("plan");
    } catch {
      setError("Couldn't save to the keychain. Try again.");
    } finally {
      setBusy(false);
    }
  }, [phrase]);

  const reveal = useCallback(async () => {
    setError(null);
    try {
      const owner = await readOwner();
      if (owner.state !== "present") {
        setError("No key on this device. Enter your recovery phrase first.");
        setStage("restore");
        return;
      }
      setSecret(secretKeyFromMnemonic(owner.mnemonic));
    } catch {
      setError("Couldn't read the key.");
    }
  }, []);

  const mismatch = expected !== null && address !== null && expected !== address;

  return (
    // automaticallyAdjustKeyboardInsets, because this screen does not scroll: its
    // content is shorter than the viewport, so there is no scroll range to drag
    // and the keyboard simply covers the bottom of "Restore my key". On the one
    // screen someone reaches in a panic, the button they came for was buried.
    <ScrollView
      style={styles.root}
      contentContainerStyle={[styles.content, { paddingTop: topPad, paddingBottom: bottomPad }]}
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled">
      {stage === "restore" && (
        <>
          <Text style={styles.h1}>This device lost its key</Text>
          <Text style={styles.lede}>
            The key was stored here and the phone&apos;s keystore no longer has it. That normally happens when
            the fingerprint or face setup changed, which wipes anything locked to it.
          </Text>
          <Text style={styles.lede}>
            <Text style={styles.strong}>Your funds are fine.</Text> They are in the agent&apos;s Solana wallet
            on-chain, not on this phone — and your recovery phrase re-derives that wallet exactly.
          </Text>

          <Text style={styles.label}>Recovery phrase</Text>
          <TextInput
            style={styles.input}
            value={phrase}
            onChangeText={(t) => {
              setPhrase(t);
              setError(null);
            }}
            placeholder="twelve words, separated by spaces"
            placeholderTextColor={C.faint}
            multiline
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="off"
            spellCheck={false}
            textContentType="none"
          />
          {(() => {
            const c = validateMnemonic(phrase);
            return c.ok ? (
              <Text style={styles.preview}>agent wallet {agentFromMnemonic(c.mnemonic).address}</Text>
            ) : null;
          })()}
          {error && <Text style={styles.error}>{error}</Text>}

          <Pressable style={styles.primary} disabled={busy} onPress={restore}>
            {busy ? <ActivityIndicator color="#08120e" /> : <Text style={styles.primaryText}>Restore my key</Text>}
          </Pressable>

          <View style={styles.divider} />
          <Text style={styles.smallHead}>If you don&apos;t have the phrase</Text>
          <Text style={styles.small}>
            Then this wallet cannot be recovered — not by us, not by anyone. The key exists only as your written
            phrase and, until now, on this device.
          </Text>
          <Pressable
            style={styles.danger}
            onPress={async () => {
              await forgetOwner();
              router.replace("/onboarding");
            }}
          >
            <Text style={styles.dangerText}>Forget this wallet and start fresh</Text>
          </Pressable>
        </>
      )}

      {stage === "plan" && (
        <>
          <Text style={styles.h1}>Your agent wallet</Text>
          <Text style={styles.lede}>
            The agent trades from one ordinary Solana wallet, derived from your recovery phrase. To move its
            funds, import the phrase or the key into a wallet app you control and send from there. Nothing on
            this phone can stop you, and nothing here is bound by the agent&apos;s caps — those are warden&apos;s
            own software, not a limit on the key.
          </Text>

          <View style={styles.card}>
            <Text style={styles.cardLabel}>wallet address</Text>
            <Text style={styles.cardAddr} selectable>
              {address ?? "—"}
            </Text>
            <Text style={styles.cardLabel}>derivation path</Text>
            <Text style={styles.cardAddr}>{SOLANA_DERIVATION_PATH}</Text>
          </View>

          {mismatch && (
            <Text style={styles.errorBox}>
              This phrase derives a different wallet than the one this phone created ({expected}). It may be a
              different phrase — check before you rely on it.
            </Text>
          )}

          {address && (
            <Pressable style={styles.ghost} onPress={() => Linking.openURL(addressUrl(address, chainId))}>
              <Text style={styles.ghostText}>see what it holds on Solscan →</Text>
            </Pressable>
          )}

          <Text style={styles.hint}>
            Import the 12 words into Phantom, Solflare or Backpack and pick the account at {SOLANA_DERIVATION_PATH}
            , or import the secret key below. Either way, check the address matches before sending anything.
            Addresses are case-sensitive.
          </Text>

          {!secret ? (
            <Pressable style={styles.dangerSolid} onPress={reveal}>
              <Text style={styles.dangerSolidText}>Show the secret key — anyone who sees it can spend the funds</Text>
            </Pressable>
          ) : (
            <View style={styles.card}>
              <Text style={styles.cardLabel}>secret key (base58)</Text>
              <Text style={styles.cardAddr} selectable>
                {secret}
              </Text>
              <Pressable onPress={() => setSecret(null)}>
                <Text style={styles.ghostText}>hide it again</Text>
              </Pressable>
            </View>
          )}

          {error && <Text style={styles.error}>{error}</Text>}

          <Pressable style={styles.ghost} onPress={() => router.replace("/")}>
            <Text style={styles.ghostText}>back to the dashboard</Text>
          </Pressable>
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg },
  content: { paddingHorizontal: 24, gap: 12 },
  h1: { color: C.text, fontSize: 27, fontWeight: "700", letterSpacing: -0.5 },
  lede: { color: C.dim, fontSize: 15, lineHeight: 22 },
  strong: { color: C.green, fontWeight: "700" },
  label: { color: C.faint, fontSize: 11, textTransform: "uppercase", letterSpacing: 1, marginTop: 12 },
  input: {
    backgroundColor: C.bg2,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 12,
    color: C.text,
    padding: 14,
    minHeight: 110,
    fontSize: 15,
    textAlignVertical: "top",
  },
  inputOne: {
    backgroundColor: C.bg2,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 12,
    color: C.text,
    padding: 14,
    minHeight: 48,
    fontSize: 14,
  },
  hint: { color: C.faint, fontSize: 12, lineHeight: 18 },
  preview: { color: C.dim, fontSize: 12 },
  error: { color: C.red, fontSize: 13, lineHeight: 19 },
  errorBox: {
    color: C.red,
    fontSize: 13,
    lineHeight: 19,
    backgroundColor: "rgba(251,113,133,0.10)",
    borderColor: "rgba(251,113,133,0.30)",
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
  },
  warnText: { color: C.gold, fontSize: 12.5, lineHeight: 19 },
  card: { backgroundColor: C.bg2, borderRadius: 12, padding: 14, gap: 8 },
  cardLabel: { color: C.faint, fontSize: 11, textTransform: "uppercase", letterSpacing: 1 },
  cardAddr: { color: C.text2, fontSize: 12 },
  balRow: { flexDirection: "row", justifyContent: "space-between", gap: 12 },
  balSym: { color: C.text, fontSize: 14, fontWeight: "600" },
  balSymDim: { color: C.dim, fontSize: 13 },
  balAmt: { color: C.text, fontSize: 14, fontVariant: ["tabular-nums"] },
  muted: { color: C.faint, fontSize: 13 },
  primary: {
    backgroundColor: C.gold,
    borderRadius: 12,
    minHeight: 52,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 8,
  },
  primaryOff: { opacity: 0.45 },
  primaryText: { color: "#08120e", fontSize: 16, fontWeight: "700" },
  busyRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  dangerSolid: {
    backgroundColor: C.red,
    borderRadius: 12,
    minHeight: 54,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 10,
    paddingHorizontal: 16,
  },
  dangerSolidText: { color: "#2a0a10", fontSize: 15, fontWeight: "700", textAlign: "center" },
  divider: { height: 1, backgroundColor: C.border, marginVertical: 18 },
  smallHead: { color: C.text2, fontSize: 14, fontWeight: "600" },
  small: { color: C.faint, fontSize: 13, lineHeight: 20 },
  danger: {
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 10,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "rgba(251,113,133,0.35)",
  },
  dangerText: { color: C.red, fontSize: 14 },
  ghost: { minHeight: 44, alignItems: "center", justifyContent: "center", marginTop: 8 },
  ghostText: { color: C.faint, fontSize: 13 },
});
