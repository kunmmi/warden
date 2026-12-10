import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { router } from "expo-router";
import { signGrant } from "@/crypto/signGrant";
import { saveGrant } from "@/crypto/grantStore";
import { isMock } from "@/net/api";
// A VALUE import, not just a type. The tradeable set is read from the shared core
// package so the screen lists what the agent may actually touch — and because a
// type-only import would be erased at compile time, leaving the Metro alias for
// @warden/core configured but never exercised, which is the same as untested.
import { TRADEABLE_SYMBOLS, isSolanaAddress, type GrantCaps } from "@warden/core";
import { agentFromMnemonic } from "@/crypto/mnemonic";
import { readOwner } from "@/crypto/keystore";
import { useBottomPad, useTopPad } from "@/ui/insets";
import { C } from "@/ui/tokens";

/**
 * The agent wallet and its caps — what the agent will be allowed to do, before it can.
 *
 * This screen's job is comprehension, not decoration. On Solana the caps below
 * are NOT enforced on-chain: they are checked by warden's own policy code before
 * the agent signs anything, and the key lives with that code. They stop bugs and
 * runaway strategies; they do not stop an attacker who owns the agent's machine.
 * The one hard limit is how much you send to the wallet — so the screen says that
 * in plain words rather than showing five sliders and hoping.
 *
 * Presets and values are the same three the dashboard offers, so a person who set
 * up on desktop sees the same choices here.
 */

const PRESETS: { id: string; label: string; blurb: string; caps: GrantCaps }[] = [
  {
    id: "scout",
    label: "cautious · the scout",
    blurb: "dip a toe — tiny trades, tight leash",
    caps: { perTradeUsdg: 10, dailyUsdg: 50, expiryDays: 7, maxDrawdownPct: 5, maxOpsPerDay: 24 },
  },
  {
    id: "outlaw",
    label: "balanced · the outlaw",
    blurb: "the sensible default",
    caps: { perTradeUsdg: 50, dailyUsdg: 500, expiryDays: 14, maxDrawdownPct: 10, maxOpsPerDay: 48 },
  },
  {
    id: "warlord",
    label: "bold · the warlord",
    blurb: "bigger arrows, wider walls",
    caps: { perTradeUsdg: 200, dailyUsdg: 2000, expiryDays: 30, maxDrawdownPct: 15, maxOpsPerDay: 96 },
  },
];

export default function Grant() {
  const topPad = useTopPad();
  const bottomPad = useBottomPad();
  const [preset, setPreset] = useState(PRESETS[1]);
  const [owner, setOwner] = useState<string | null>(null);
  const [withdraw, setWithdraw] = useState("");
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState("signing…");
  const [signed, setSigned] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      const status = await readOwner();
      if (status.state === "present") {
        try {
          setOwner(agentFromMnemonic(status.mnemonic).address);
        } catch {
          setOwner(null);
        }
      }
    })();
  }, []);

  const caps = preset.caps;

  const sign = useCallback(async () => {
    setError(null);
    setBusy(true);
    try {
      const status = await readOwner();
      if (status.state !== "present") {
        // Re-read rather than trusting the address held in state: the OS can
        // invalidate the key between screens, and signing with a stale
        // assumption would fail confusingly deep inside the SDK.
        setError("Your key isn't available. Restart onboarding.");
        return;
      }
      const to = withdraw.trim();
      if (to && !isSolanaAddress(to)) {
        setError("That withdrawal address doesn't look like a Solana address (32–44 base58 characters).");
        return;
      }
      const { grant } = await signGrant({
        mnemonic: status.mnemonic,
        caps,
        withdrawalAddresses: to ? [to] : [],
        onProgress: setStep,
      });
      await saveGrant(grant);
      setSigned(grant.wallet);
    } catch (e) {
      setError(e instanceof Error ? `${e.message}` : "Signing failed.");
    } finally {
      setBusy(false);
    }
  }, [caps, withdraw]);

  // Say it before the walkthrough, not as a thrown error at the end of it.
  // signGrant refuses too — that is the real enforcement, and this is the part
  // that stops someone reading four screens of caps that will never be signed.
  if (isMock) {
    return (
      <ScrollView
        style={styles.root}
        contentContainerStyle={[styles.content, { paddingTop: topPad, paddingBottom: bottomPad }]}>
        <Text style={styles.h1}>Not in a demo build</Text>
        <Text style={styles.lede}>
          This build reads generated data — the balances and trades it shows are invented on the phone. So it
          will not create an agent wallet, because that would produce a real Solana address that real money
          could be sent to, and every number this app then showed you about it would be fiction.
        </Text>
        <Text style={styles.lede}>
          Your recovery phrase is real and is safe on this device. To actually run an agent, install a build
          pointed at your own worker.
        </Text>
        <Pressable style={styles.primary} onPress={() => router.replace("/")}>
          <Text style={styles.primaryText}>Look around the demo</Text>
        </Pressable>
      </ScrollView>
    );
  }

  return (
    <ScrollView style={styles.root} contentContainerStyle={[styles.content, { paddingTop: topPad, paddingBottom: bottomPad }]}>
      <Text style={styles.h1}>Your agent wallet</Text>
      <Text style={styles.lede}>
        You&apos;re about to create the agent&apos;s hot wallet: one Solana key, derived from your recovery phrase.
        The limits below are enforced by warden&apos;s own policy code before the agent signs a trade — not
        by the blockchain. They stop bugs and runaway strategies, not someone who takes over the machine the
        agent runs on. What truly bounds your loss is how much you fund the wallet with, so send it only
        what you can afford to lose.
      </Text>

      <Text style={styles.section}>temperament</Text>
      {PRESETS.map((p) => {
        const on = p.id === preset.id;
        return (
          <Pressable key={p.id} style={[styles.preset, on && styles.presetOn]} onPress={() => setPreset(p)}>
            <View style={styles.presetHead}>
              <Text style={[styles.presetLabel, on && styles.presetLabelOn]}>{p.label}</Text>
              {on && <Text style={styles.check}>✓</Text>}
            </View>
            <Text style={styles.presetBlurb}>{p.blurb}</Text>
          </Pressable>
        );
      })}

      <Text style={styles.section}>what it may do</Text>
      <View style={styles.caps}>
        <Cap label="most per trade" value={`${caps.perTradeUsdg} USDC`} />
        <Cap label="most per day" value={`${caps.dailyUsdg} USDC`} />
        <Cap label="trades per day" value={`${caps.maxOpsPerDay}`} />
        <Cap label="grant expires in" value={`${caps.expiryDays} days`} />
        <Cap label="stops out at" value={`−${caps.maxDrawdownPct}% drawdown`} last />
      </View>

      <Text style={styles.section}>what it may trade</Text>
      <View style={styles.symbols}>
        {TRADEABLE_SYMBOLS.map((s) => (
          <Text key={s} style={styles.symbol}>
            {s}
          </Text>
        ))}
      </View>
      <Text style={styles.symbolNote}>
        {TRADEABLE_SYMBOLS.length} assets, read from the same registry the worker uses, with USDC as cash.
        Anything not on this list has to be added by you.
      </Text>

      <Text style={styles.section}>what it may never do</Text>
      <View style={styles.nevers}>
        <Never text="Send USDC to an address you didn't register — transfers need a registered address and your explicit confirmation. (Policy-enforced, not on-chain.)" />
        <Never text="Trade an asset outside the allowed list. Adding one is your decision, not the agent's." />
        <Never text="Keep trading past its expiry. The agent stands down on schedule — but that is warden's code, not the chain." />
        <Never text="Receive your recovery phrase. It never leaves this phone. The wallet key derived from it is kept in this phone's keychain." />
      </View>

      {owner && (
        <View style={styles.ownerBox}>
          <Text style={styles.ownerLabel}>agent wallet</Text>
          <Text style={styles.ownerAddr}>{owner}</Text>
        </View>
      )}

      {!signed && (
        <>
          <Text style={styles.section}>withdrawal address (optional)</Text>
          <TextInput
            style={styles.input}
            value={withdraw}
            onChangeText={(t) => {
              setWithdraw(t);
              setError(null);
            }}
            placeholder="a Solana wallet you control"
            placeholderTextColor={C.faint}
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
          />
          <Text style={styles.symbolNote}>
            The only address the agent may send USDC to. Leave it empty and the agent cannot transfer out at all.
            Addresses are case-sensitive — paste, don&apos;t retype.
          </Text>
        </>
      )}

      {signed ? (
        <View style={styles.done}>
          <Text style={styles.doneTitle}>Agent wallet created</Text>
          <Text style={styles.doneLabel}>wallet address</Text>
          <Text style={styles.doneAddr}>{signed}</Text>
          <Text style={styles.doneText}>
            Fund this address with USDC and a little SOL for fees to let the agent trade live — and only what you
            can afford to lose. Until you switch live trading on, it trades on paper. Your recovery phrase never
            left this phone.
          </Text>
        </View>
      ) : (
        <>
          {error && <Text style={styles.error}>{error}</Text>}
          <Pressable style={[styles.primary, busy && styles.primaryOff]} disabled={busy} onPress={sign}>
            {busy ? (
              <View style={styles.busyRow}>
                <ActivityIndicator color="#08120e" />
                <Text style={styles.primaryText}>{step}</Text>
              </View>
            ) : (
              <Text style={styles.primaryText}>Create the agent wallet</Text>
            )}
          </Pressable>
          <Text style={styles.signNote}>
            Everything happens on this device. The grant holds the wallet key so a worker you point this phone at
            can trade; your recovery phrase is not part of it and is never sent anywhere.
          </Text>
        </>
      )}

      <Pressable style={styles.secondary} onPress={() => router.replace("/")}>
        <Text style={styles.secondaryText}>{signed ? "Go to the dashboard" : "Skip for now"}</Text>
      </Pressable>
    </ScrollView>
  );
}

/**
 * `last` drops the trailing rule. Without it the final row still drew its
 * separator 5dp above the card's own bottom edge — a divider between the last
 * value and nothing, which then read as the card's edge and made the real edge
 * look misaligned.
 */
function Cap({ label, value, last }: { label: string; value: string; last?: boolean }) {
  return (
    <View style={[styles.capRow, last && styles.capRowLast]}>
      <Text style={styles.capLabel}>{label}</Text>
      <Text style={styles.capValue}>{value}</Text>
    </View>
  );
}

function Never({ text }: { text: string }) {
  return (
    <View style={styles.neverRow}>
      <Text style={styles.neverMark}>✕</Text>
      <Text style={styles.neverText}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg },
  content: { paddingHorizontal: 24, gap: 12 },
  h1: { color: C.text, fontSize: 28, fontWeight: "700", letterSpacing: -0.5 },
  lede: { color: C.dim, fontSize: 15, lineHeight: 22 },
  section: {
    color: C.faint,
    fontSize: 11,
    textTransform: "uppercase",
    letterSpacing: 1.3,
    marginTop: 18,
  },
  preset: {
    backgroundColor: C.bg2,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 12,
    padding: 14,
    gap: 4,
    minHeight: 60,
  },
  presetOn: { borderColor: C.gold, backgroundColor: "rgba(52,211,166,0.10)" },
  presetHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  presetLabel: { color: C.text2, fontSize: 15, fontWeight: "600" },
  presetLabelOn: { color: C.gold },
  presetBlurb: { color: C.faint, fontSize: 12.5 },
  check: { color: C.gold, fontSize: 15 },
  caps: { backgroundColor: C.bg2, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 4 },
  capRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingVertical: 11,
    borderBottomWidth: 1,
    borderBottomColor: C.border,
    gap: 12,
  },
  capRowLast: { borderBottomWidth: 0 },
  capLabel: { color: C.dim, fontSize: 14 },
  capValue: { color: C.text, fontSize: 14, fontWeight: "600", fontVariant: ["tabular-nums"] },
  symbols: { flexDirection: "row", flexWrap: "wrap", gap: 7, marginTop: 2 },
  symbol: {
    color: C.text2,
    fontSize: 12.5,
    backgroundColor: C.bg2,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 6,
    paddingVertical: 5,
    paddingHorizontal: 9,
    overflow: "hidden",
  },
  symbolNote: { color: C.faint, fontSize: 12, lineHeight: 18, marginTop: 6 },
  nevers: { gap: 10, marginTop: 2 },
  neverRow: { flexDirection: "row", gap: 10 },
  neverMark: { color: C.red, fontSize: 13, marginTop: 2 },
  neverText: { color: C.dim, fontSize: 13.5, lineHeight: 20, flexShrink: 1 },
  ownerBox: { backgroundColor: C.bg2, borderRadius: 10, padding: 13, gap: 4, marginTop: 14 },
  ownerLabel: { color: C.faint, fontSize: 11, textTransform: "uppercase", letterSpacing: 1 },
  ownerAddr: { color: C.text2, fontSize: 12 },
  input: {
    backgroundColor: C.bg2,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 12,
    color: C.text,
    padding: 14,
    minHeight: 48,
    fontSize: 14,
  },
  primary: {
    backgroundColor: C.gold,
    borderRadius: 12,
    minHeight: 52,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 16,
  },
  primaryOff: { opacity: 0.6 },
  primaryText: { color: '#08120e', fontSize: 16, fontWeight: '700' },
  busyRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  signNote: { color: C.faint, fontSize: 12, lineHeight: 18, marginTop: 8 },
  error: { color: C.red, fontSize: 13, lineHeight: 19, marginTop: 12 },
  done: {
    backgroundColor: 'rgba(52,211,153,0.10)',
    borderColor: 'rgba(52,211,153,0.35)',
    borderWidth: 1,
    borderRadius: 12,
    padding: 15,
    gap: 6,
    marginTop: 16,
  },
  doneTitle: { color: C.green, fontSize: 15, fontWeight: '700' },
  doneLabel: { color: C.faint, fontSize: 11, textTransform: 'uppercase', letterSpacing: 1, marginTop: 4 },
  doneAddr: { color: C.text, fontSize: 12 },
  doneText: { color: C.dim, fontSize: 13, lineHeight: 19, marginTop: 4 },
  secondary: {
    backgroundColor: C.bg2,
    borderRadius: 12,
    minHeight: 52,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: C.border,
    marginTop: 8,
  },
  secondaryText: { color: C.text2, fontSize: 15 },
});
