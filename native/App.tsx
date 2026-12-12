/**
 * Watchwell for the television (Amazon Fire TV first; any Android TV device). A 10-foot interface driven by a remote:
 * every control is a focusable view that moves with the D-pad, shows a clear focus ring, and acts on the select button;
 * the remote's Back button goes back. It talks to the same instance through the same generated `api` and `shared/`
 * rules as the web app, so the catalog, the person's library, progress and watchlist are one state across both.
 *
 * Rendered by the host FeltKit generates (`feltkit build android`), inside <FeltKitProvider>. TV declarations (leanback
 * launcher, banner, no touchscreen required) are added by native/plugins/with-fire-tv.js; see scripts/build-firetv.mjs.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BackHandler, Image, Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type ViewStyle } from "react-native";
import { useConnectionState, useMutation, useQuery, useSession, type NativeAppProps } from "@feltdb/feltkit/native";
import { api } from "../feltkit/_generated/api";
import type { Card } from "../feltkit/_cards";
import { STATE_LABEL, progressLabel, type ViewingState } from "../shared/domain";
import { describe } from "../shared/rules";
import { hash } from "../shared/text";

const C = { bg: "#0b0b10", panel: "#15151e", line: "#2a2a38", text: "#f2f1f6", muted: "#a3a1b3", faint: "#6f6d82", accent: "#f5c518", netflix: "#e50914", good: "#46c98b", info: "#7aa7ff" };
// TV overscan: keep everything inside about 5% of each edge.
const SAFE = { h: 48, v: 27 };

type Tab = "tonight" | "continue" | "watchlist" | "library" | "search";
const TABS: Array<[Tab, string]> = [
  ["tonight", "Tonight"],
  ["continue", "Continue"],
  ["watchlist", "Watchlist"],
  ["library", "Library"],
  ["search", "Search"],
];

export default function App({ link, onLinkHandled }: NativeAppProps) {
  const { session, signInAsDevUser } = useSession();
  const live = useConnectionState();
  const [notice, setNotice] = useState<string | null>(null);
  const principal = session?.principal ?? null;

  const tried = useRef(false);
  useEffect(() => {
    if (session && !principal && session.devUsers.length && !tried.current) {
      tried.current = true;
      void signInAsDevUser(session.devUsers[0]!.id).catch((e) => setNotice(describe(e)));
    }
  }, [session, principal, signInAsDevUser]);
  useEffect(() => {
    if (!link) return;
    if ("message" in link) setNotice(link.message);
    onLinkHandled();
  }, [link, onLinkHandled]);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(t);
  }, [notice]);

  const [tab, setTab] = useState<Tab>("tonight");
  const [open, setOpen] = useState<string | null>(null);

  // The remote's Back button: close a title first, then go back to Tonight, then let the system leave the app.
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (open) return setOpen(null), true;
      if (tab !== "tonight") return setTab("tonight"), true;
      return false;
    });
    return () => sub.remove();
  }, [open, tab]);

  const fail = useCallback((e: unknown) => setNotice(describe(e)), []);

  return (
    <View style={s.root}>
      <View style={s.header}>
        <Text style={s.brand}>
          Watch<Text style={{ color: C.accent }}>well</Text>
        </Text>
        {!open && principal && (
          <View style={s.tabs}>
            {TABS.map(([id, label], i) => (
              <Focusable key={id} onPress={() => setTab(id)} style={[s.tab, tab === id && s.tabOn]} focusedStyle={s.tabFocus} preferred={i === 0 && !open}>
                <Text style={[s.tabText, tab === id && { color: C.bg }]}>{label}</Text>
              </Focusable>
            ))}
          </View>
        )}
        <View style={[s.dot, { backgroundColor: live ? C.good : C.faint }]} />
      </View>

      {!session ? (
        <Text style={s.muted}>Connecting…</Text>
      ) : !principal ? (
        <SignInTV onError={fail} />
      ) : open ? (
        <Detail id={open} onOpen={setOpen} onError={fail} onSay={setNotice} />
      ) : (
        <Browse tab={tab} onOpen={setOpen} />
      )}

      {notice && (
        <View style={s.toast}>
          <Text style={s.toastText}>{notice}</Text>
        </View>
      )}
    </View>
  );
}

// ── Focus ──────────────────────────────────────────────────────────────────────────────────────────────────────
/** A control the remote can reach: focus ring and slight lift when focused, select = onPress. */
function Focusable({ children, onPress, style, focusedStyle, preferred, onFocus }: { children: ReactNode; onPress?(): void; style?: any; focusedStyle?: ViewStyle; preferred?: boolean; onFocus?(): void }) {
  const [focused, setFocused] = useState(false);
  return (
    <Pressable
      focusable
      hasTVPreferredFocus={preferred}
      onPress={onPress}
      onFocus={() => {
        setFocused(true);
        onFocus?.();
      }}
      onBlur={() => setFocused(false)}
      style={[style, focused && [s.focus, focusedStyle]]}
    >
      {children}
    </Pressable>
  );
}

// ── Browse ─────────────────────────────────────────────────────────────────────────────────────────────────────
function Browse({ tab, onOpen }: { tab: Tab; onOpen(id: string): void }) {
  const [spot, setSpot] = useState<Card | null>(null);
  const overview = useQuery(api.home.overview, tab === "continue" || tab === "tonight" ? {} : "skip");
  const tonight = useQuery(api.home.tonight, tab === "tonight" ? { count: 12 } : "skip");
  const watchlist = useQuery(api.watchlist.list, tab === "watchlist" ? {} : "skip");
  const library = useQuery(api.library.list, tab === "library" ? {} : "skip");
  const [q, setQ] = useState("");
  const results = useQuery(api.catalog.search, tab === "search" && q.trim().length > 1 ? { text: q.trim(), limit: 30 } : "skip");

  const rows: Array<[string, Card[] | undefined]> = useMemo(() => {
    if (tab === "tonight") return [["Picked for tonight", tonight?.items], ["Continue watching", overview?.continueWatching]];
    if (tab === "continue") return [["Continue watching", overview?.continueWatching], ["Pick up where you left off", overview?.pickUp], ["Recently saved", overview?.recentlySaved]];
    if (tab === "watchlist") return [["Your watchlist", watchlist?.map((w) => w.card)]];
    if (tab === "library") {
      const items = library?.items ?? [];
      const by = (st: string) => items.filter((i) => i.entry.state === st && i.entry.basis !== "unconfirmed").map((i) => i.card);
      return [["Watching", library && by("in_progress")], ["Paused", library && by("paused")], ["Finished", library && by("completed")], ["To confirm", library && items.filter((i) => i.entry.basis === "unconfirmed").map((i) => i.card)]];
    }
    return [["Results", results?.items]];
  }, [tab, tonight, overview, watchlist, library, results]);

  useEffect(() => setSpot(null), [tab]);
  const first = rows.find(([, c]) => c && c.length)?.[1]?.[0] ?? null;
  const shown = spot ?? first;

  return (
    <View style={{ flex: 1 }}>
      {tab === "search" && (
        <TextInput
          style={s.input}
          placeholder="Search titles, actors, directors"
          placeholderTextColor={C.faint}
          value={q}
          onChangeText={setQ}
          autoFocus
          returnKeyType="search"
        />
      )}
      <Spotlight card={shown} />
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: SAFE.v }}>
        {rows.map(([title, cards], r) =>
          cards && cards.length ? (
            <View key={title} style={{ marginBottom: 14 }}>
              <Text style={s.rowTitle}>{title}</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingVertical: 6, paddingRight: SAFE.h }}>
                {cards.map((c, i) => (
                  <Focusable key={c.id} style={s.posterWrap} onPress={() => onOpen(c.id)} onFocus={() => setSpot(c)} preferred={r === 0 && i === 0 && tab !== "search"}>
                    <Poster card={c} width={112} />
                  </Focusable>
                ))}
              </ScrollView>
            </View>
          ) : null,
        )}
        {rows.every(([, c]) => c && !c.length) && <Text style={s.muted}>{tab === "search" ? (q ? "Nothing in the catalog matches." : "") : "Nothing here yet. Use Watchwell on your phone or computer to import your Netflix history and build your watchlist."}</Text>}
      </ScrollView>
    </View>
  );
}

/** The focused title, large: what it is, where you are with it, and why it was picked. */
function Spotlight({ card }: { card: Card | null }) {
  if (!card) return <View style={s.spot} />;
  return (
    <View style={s.spot}>
      <Text style={s.spotTitle} numberOfLines={1}>
        {card.title}
      </Text>
      <Text style={s.facts}>{facts(card)}</Text>
      {(card.state && card.state !== "not_started") || card.progress ? <Text style={[s.facts, { color: C.accent }]}>{where(card)}</Text> : null}
      {card.reasons?.length ? <Text style={s.reasons}>{card.reasons.join("  ·  ")}</Text> : <Text style={s.reasons}>{card.genres.slice(0, 4).join("  ·  ")}</Text>}
    </View>
  );
}

// ── Title ──────────────────────────────────────────────────────────────────────────────────────────────────────
function Detail({ id, onOpen, onError, onSay }: { id: string; onOpen(id: string): void; onError(e: unknown): void; onSay(t: string): void }) {
  const d = useQuery(api.catalog.title, { id });
  const setState = useMutation(api.library.setState);
  const setProgress = useMutation(api.library.setProgress);
  const add = useMutation(api.watchlist.add);
  const remove = useMutation(api.watchlist.remove);
  const [season, setSeason] = useState<number | undefined>();
  useEffect(() => {
    if (d && season === undefined) setSeason(d.progress?.season ?? d.seasons[0]?.season);
  }, [d]);
  if (!d) return <Text style={s.muted}>Loading…</Text>;
  const t = d.title;
  const state = (d.library?.state ?? "not_started") as ViewingState;
  const launch = (d.availability.find((a) => a.provider === "netflix") ?? d.availability[0]) ?? null;
  const started = state === "in_progress" || state === "paused";
  const pos = progressLabel(d.progress);
  const eps = d.seasons.find((x) => x.season === season)?.episodes ?? [];

  const watch = async () => {
    if (!launch?.launch) return;
    try {
      await openProvider(launch.launch.url);
      if (state === "not_started") onSay("Started it? Choose “Watching” so it shows in Continue.");
    } catch (e) {
      onError(e);
    }
  };

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: SAFE.v * 2 }}>
      <View style={{ flexDirection: "row", gap: 28 }}>
        <Poster card={d.card} width={180} />
        <View style={{ flex: 1 }}>
          <Text style={s.detailTitle}>{t.title}</Text>
          <Text style={s.facts}>{facts(d.card)}</Text>
          <Text style={[s.facts, { marginTop: 4 }]}>{t.genres.join("  ·  ")}</Text>
          <Text style={[s.facts, { color: C.accent, marginTop: 8 }]}>
            {STATE_LABEL[state]}
            {pos ? `  ·  ${pos}` : ""}
            {d.library?.basis && d.library.basis !== "manual" ? `  ·  ${d.library.basis === "unconfirmed" ? "from your Netflix history, not confirmed" : `${d.library.basis} from Netflix history`}` : ""}
          </Text>
          {t.description ? (
            <Text style={s.desc} numberOfLines={4}>
              {t.description}
            </Text>
          ) : null}
          <View style={s.buttons}>
            {launch?.launch ? (
              <Focusable preferred style={[s.btn, { backgroundColor: launch.provider === "netflix" ? C.netflix : C.accent }]} onPress={watch}>
                <Text style={[s.btnText, { color: "#fff" }]}>
                  {started ? "Continue" : "Watch"} on {launch.providerName}
                </Text>
              </Focusable>
            ) : (
              <Text style={s.muted}>No streaming listing is known.</Text>
            )}
            <Focusable style={s.btn} preferred={!launch?.launch} onPress={() => (d.card.onWatchlist ? remove({ titleId: id }) : add({ titleId: id })).catch(onError)}>
              <Text style={s.btnText}>{d.card.onWatchlist ? "★ On watchlist" : "☆ Watchlist"}</Text>
            </Focusable>
            <Focusable style={s.btn} onPress={() => setState({ titleId: id, state: "completed" }).catch(onError)}>
              <Text style={s.btnText}>{state === "completed" ? "✓ Watched" : "Mark watched"}</Text>
            </Focusable>
          </View>
          <View style={s.buttons}>
            {(
              [
                ["in_progress", "Watching"],
                ["paused", "Paused"],
                ["abandoned", "Stopped"],
                ["not_interested", "Not for me"],
              ] as const
            ).map(([st, label]) => (
              <Focusable key={st} style={[s.chip, state === st && s.chipOn]} onPress={() => setState({ titleId: id, state: st }).catch(onError)}>
                <Text style={[s.chipText, state === st && { color: C.bg }]}>{label}</Text>
              </Focusable>
            ))}
          </View>
          {launch && (
            <Text style={s.note}>
              {launch.basis === "tmdb-justwatch" ? `Availability verified for ${launch.region}.` : "Listed on Netflix (Wikidata); not verified for your region."} {launch.providerName} resumes from its own
              record of your progress.
            </Text>
          )}
        </View>
      </View>

      {d.seasons.length > 0 && (
        <View style={{ marginTop: 22 }}>
          <Text style={s.rowTitle}>Episodes — choose the one you are on</Text>
          <ScrollView horizontal contentContainerStyle={{ gap: 8, paddingVertical: 6 }}>
            {d.seasons.map((x) => (
              <Focusable key={x.season} style={[s.chip, season === x.season && s.chipOn]} onPress={() => setSeason(x.season)}>
                <Text style={[s.chipText, season === x.season && { color: C.bg }]}>Season {x.season}</Text>
              </Focusable>
            ))}
          </ScrollView>
          {eps.map((e) => {
            const here = d.progress?.season === season && d.progress?.episode === e.number;
            return (
              <Focusable
                key={e.number}
                style={[s.ep, here && { borderColor: C.accent }]}
                onPress={() => setProgress({ titleId: id, season: season!, episode: e.number, episodeTitle: e.name }).then(() => onSay(`Saved: S${season} · E${e.number}`), onError)}
              >
                <Text style={s.epText}>
                  E{e.number}  {e.name}
                  {e.runtime ? `  ·  ${e.runtime} min` : ""}
                  {here ? "   ← you are here" : ""}
                </Text>
              </Focusable>
            );
          })}
        </View>
      )}

      {d.related.length > 0 && (
        <View style={{ marginTop: 22 }}>
          <Text style={s.rowTitle}>Related</Text>
          <ScrollView horizontal contentContainerStyle={{ paddingVertical: 6 }}>
            {d.related.map((c) => (
              <Focusable key={c.id} style={s.posterWrap} onPress={() => onOpen(c.id)}>
                <Poster card={c} width={96} />
              </Focusable>
            ))}
          </ScrollView>
        </View>
      )}
    </ScrollView>
  );
}

/**
 * Open the provider. On a TV, Netflix's own app should take a netflix.com/title link; whether Fire OS hands it to the
 * Netflix app rather than a browser is not verified on a device (see README, "Fire TV"). The nflx scheme is tried
 * first for that reason, then the https page.
 */
async function openProvider(url: string) {
  const m = url.match(/netflix\.com\/title\/(\d+)/);
  if (m) {
    try {
      await Linking.openURL(`nflx://www.netflix.com/title/${m[1]}`);
      return;
    } catch {
      /* fall through to the https link */
    }
  }
  await Linking.openURL(url);
}

// ── Sign in (production instances; development signs in as a dev user) ─────────────────────────────────────────
function SignInTV({ onError }: { onError(e: unknown): void }) {
  const { signIn } = useSession();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  return (
    <View style={{ width: 420, gap: 12 }}>
      <Text style={s.detailTitle}>Sign in</Text>
      <TextInput style={s.input} placeholder="E-mail" placeholderTextColor={C.faint} value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address" />
      <TextInput style={s.input} placeholder="Password" placeholderTextColor={C.faint} value={password} onChangeText={setPassword} secureTextEntry />
      <Focusable style={[s.btn, { backgroundColor: C.accent }]} onPress={() => signIn({ email: email.trim(), password }).catch(onError)}>
        <Text style={[s.btnText, { color: C.bg }]}>Sign in</Text>
      </Focusable>
    </View>
  );
}

// ── Pieces ─────────────────────────────────────────────────────────────────────────────────────────────────────
function Poster({ card, width }: { card: Card; width: number }) {
  const [broken, setBroken] = useState(false);
  const hue = parseInt(hash(card.title), 16) % 360;
  const pct = card.progress?.percent;
  const badge = card.state === "completed" ? "Watched" : card.state === "in_progress" ? (card.stateBasis === "unconfirmed" ? "Seen?" : "Watching") : card.state === "paused" ? "Paused" : null;
  return (
    <View style={{ width, height: width * 1.5, borderRadius: 8, overflow: "hidden", backgroundColor: `hsl(${hue}, 40%, 22%)` }}>
      {card.posterUrl && !broken ? (
        <Image source={{ uri: card.posterUrl }} style={{ width: "100%", height: "100%" }} onError={() => setBroken(true)} />
      ) : (
        <View style={{ flex: 1, justifyContent: "flex-end", padding: 8 }}>
          <Text style={{ color: C.text, fontWeight: "800", fontSize: width > 150 ? 22 : 15 }}>{card.title}</Text>
          <Text style={{ color: C.muted, fontSize: 10 }}>{card.year ?? ""}</Text>
        </View>
      )}
      {badge && (
        <View style={s.badge}>
          <Text style={s.badgeText}>{badge}</Text>
        </View>
      )}
      {card.onWatchlist && (
        <View style={[s.badge, { left: undefined, right: 4, backgroundColor: C.accent }]}>
          <Text style={[s.badgeText, { color: C.bg }]}>★</Text>
        </View>
      )}
      {pct !== undefined && (
        <View style={s.bar}>
          <View style={{ width: `${Math.min(100, pct)}%`, height: "100%", backgroundColor: C.accent }} />
        </View>
      )}
    </View>
  );
}

function facts(c: Card): string {
  const b: string[] = [];
  if (c.year) b.push(String(c.year));
  if (c.kind === "series") b.push(c.seasons ? `${c.seasons} season${c.seasons === 1 ? "" : "s"}` : "Series");
  else if (c.runtimeMinutes) b.push(`${c.runtimeMinutes} min`);
  if (c.ratingValue !== undefined && c.ratingScale) b.push(`★ ${((c.ratingValue / c.ratingScale) * 10).toFixed(1)}`);
  if (c.contentRating) b.push(c.contentRating);
  return b.join("   ");
}
function where(c: Card): string {
  const p = progressLabel(c.progress);
  const st = c.state ? (STATE_LABEL[c.state as ViewingState] ?? c.state) : "";
  return [st, p].filter(Boolean).join("  ·  ");
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg, paddingHorizontal: SAFE.h, paddingTop: SAFE.v },
  header: { flexDirection: "row", alignItems: "center", gap: 24, marginBottom: 10 },
  brand: { color: C.text, fontSize: 24, fontWeight: "800" },
  tabs: { flexDirection: "row", gap: 8, flex: 1 },
  tab: { paddingHorizontal: 16, paddingVertical: 7, borderRadius: 20, borderWidth: 2, borderColor: "transparent" },
  tabOn: { backgroundColor: C.text },
  tabFocus: { borderColor: C.accent },
  tabText: { color: C.muted, fontSize: 15, fontWeight: "700" },
  dot: { width: 8, height: 8, borderRadius: 4 },
  focus: { borderColor: C.accent, borderWidth: 3, transform: [{ scale: 1.06 }] },
  spot: { height: 96, justifyContent: "flex-end", marginBottom: 8 },
  spotTitle: { color: C.text, fontSize: 28, fontWeight: "800" },
  facts: { color: C.muted, fontSize: 14 },
  reasons: { color: C.faint, fontSize: 13, marginTop: 4 },
  rowTitle: { color: C.text, fontSize: 16, fontWeight: "700", marginBottom: 4 },
  posterWrap: { marginRight: 14, borderRadius: 10, borderWidth: 3, borderColor: "transparent" },
  muted: { color: C.muted, fontSize: 15 },
  input: { backgroundColor: C.panel, color: C.text, borderRadius: 10, borderWidth: 2, borderColor: C.line, paddingHorizontal: 14, paddingVertical: 10, fontSize: 16, marginBottom: 8 },
  detailTitle: { color: C.text, fontSize: 32, fontWeight: "800", marginBottom: 4 },
  desc: { color: C.muted, fontSize: 14, lineHeight: 20, marginTop: 10, maxWidth: 620 },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: 14 },
  btn: { paddingHorizontal: 20, paddingVertical: 11, borderRadius: 10, backgroundColor: C.panel, borderWidth: 3, borderColor: "transparent" },
  btnText: { color: C.text, fontSize: 16, fontWeight: "700" },
  chip: { paddingHorizontal: 14, paddingVertical: 7, borderRadius: 18, backgroundColor: C.panel, borderWidth: 3, borderColor: "transparent" },
  chipOn: { backgroundColor: C.text },
  chipText: { color: C.muted, fontSize: 14, fontWeight: "700" },
  note: { color: C.faint, fontSize: 12, marginTop: 12, maxWidth: 620 },
  ep: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: 8, backgroundColor: C.panel, marginTop: 6, borderWidth: 3, borderColor: "transparent" },
  epText: { color: C.text, fontSize: 15 },
  badge: { position: "absolute", top: 4, left: 4, backgroundColor: C.info, borderRadius: 4, paddingHorizontal: 5, paddingVertical: 2 },
  badgeText: { color: "#001233", fontSize: 10, fontWeight: "800" },
  bar: { position: "absolute", left: 0, right: 0, bottom: 0, height: 4, backgroundColor: "rgba(255,255,255,0.2)" },
  toast: { position: "absolute", left: SAFE.h, right: SAFE.h, bottom: SAFE.v, backgroundColor: C.panel, borderRadius: 12, padding: 14, borderWidth: 1, borderColor: C.line },
  toastText: { color: C.text, fontSize: 15 },
});
