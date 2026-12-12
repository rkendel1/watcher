/**
 * Netflix viewing-history exports. Two real formats exist:
 *
 *  1. "NetflixViewingHistory.csv" (Account → Profile → Viewing activity → Download all): columns Title,Date.
 *     Dates are in the account's display locale (M/D/YY in the US, D/M/YY elsewhere) — ambiguous, so the format is
 *     detected from the whole file and reported.
 *  2. "ViewingActivity.csv" from "Download your personal information" (CONTENT_INTERACTION folder): Profile Name,
 *     Start Time (UTC), Duration, Attributes, Title, Supplemental Video Type, Device Type, Bookmark, Latest Bookmark,
 *     Country. Bookmark and Duration let a movie's position be estimated; trailers and previews are skipped.
 *
 * Neither format says whether a title was finished. Callers must not infer completion from presence in history.
 */
import { hash, normalizeTitle } from "./text.js";

export type HistoryFormat = "viewing-history" | "viewing-activity";

export interface HistoryRow {
  /** The title exactly as Netflix wrote it. */
  rawTitle: string;
  /** ISO date (YYYY-MM-DD) the row was watched, in the export's own terms. */
  date: string;
  /** The date as written in the file (provenance). */
  rawDate: string;
  profile?: string;
  /** Seconds watched in this session (viewing-activity only). */
  durationSeconds?: number;
  /** Playback position in seconds when the session ended (viewing-activity only). */
  bookmarkSeconds?: number;
  /** Stable per-row key for duplicate prevention across re-imports. */
  rowKey: string;
}

export interface ParsedHistory {
  format: HistoryFormat;
  rows: HistoryRow[];
  /** Rows dropped and why (trailers, unreadable dates, empty titles). */
  skipped: Array<{ line: number; reason: string }>;
  /** For viewing-history: which date order was used and whether the file proved it. */
  dateOrder?: { order: "MDY" | "DMY"; proven: boolean };
  profiles: string[];
}

/** RFC 4180 CSV: quoted fields, doubled quotes, CRLF or LF, BOM. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== "" || row.length) {
    row.push(field);
    if (row.length > 1 || row[0] !== "") rows.push(row);
  }
  return rows;
}

function hms(value: string | undefined): number | undefined {
  const m = /^(\d+):(\d{2}):(\d{2})$/.exec((value ?? "").trim());
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : undefined;
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

export function parseNetflixHistory(text: string): ParsedHistory {
  const table = parseCsv(text);
  if (!table.length) throw new Error("The file is empty.");
  const header = table[0]!.map((h) => h.trim().toLowerCase());
  const col = (name: string) => header.indexOf(name);
  const skipped: ParsedHistory["skipped"] = [];

  if (col("title") >= 0 && col("start time") >= 0) {
    const [ti, st, du, sv, bm, pr] = [col("title"), col("start time"), col("duration"), col("supplemental video type"), col("bookmark"), col("profile name")];
    const rows: HistoryRow[] = [];
    const profiles = new Set<string>();
    table.slice(1).forEach((r, i) => {
      const line = i + 2;
      const rawTitle = (r[ti] ?? "").trim();
      const rawDate = (r[st] ?? "").trim();
      const supplemental = sv >= 0 ? (r[sv] ?? "").trim() : "";
      if (!rawTitle) return skipped.push({ line, reason: "no title" });
      if (supplemental) return skipped.push({ line, reason: `not a viewing (${supplemental.toLowerCase()})` });
      const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}:\d{2}:\d{2})/.exec(rawDate);
      if (!m) return skipped.push({ line, reason: `unreadable start time "${rawDate}"` });
      const profile = pr >= 0 ? (r[pr] ?? "").trim() || undefined : undefined;
      if (profile) profiles.add(profile);
      rows.push({
        rawTitle,
        date: `${m[1]}-${m[2]}-${m[3]}`,
        rawDate,
        ...(profile ? { profile } : {}),
        ...(hms(r[du]) !== undefined ? { durationSeconds: hms(r[du])! } : {}),
        ...(hms(r[bm]) !== undefined ? { bookmarkSeconds: hms(r[bm])! } : {}),
        rowKey: hash(`activity|${profile ?? ""}|${rawTitle}|${rawDate}`),
      });
    });
    return { format: "viewing-activity", rows, skipped, profiles: [...profiles] };
  }

  if (col("title") >= 0 && col("date") >= 0) {
    const [ti, da] = [col("title"), col("date")];
    const raw = table.slice(1).map((r, i) => ({ line: i + 2, title: (r[ti] ?? "").trim(), date: (r[da] ?? "").trim() }));
    // Detect M/D vs D/M from the file: a first part above 12 proves D/M; a second part above 12 proves M/D.
    let dmy = false;
    let mdy = false;
    for (const r of raw) {
      const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/.exec(r.date);
      if (!m) continue;
      if (Number(m[1]) > 12) dmy = true;
      if (Number(m[2]) > 12) mdy = true;
    }
    const order: "MDY" | "DMY" = dmy && !mdy ? "DMY" : "MDY";
    const proven = dmy !== mdy;
    const rows: HistoryRow[] = [];
    for (const r of raw) {
      if (!r.title) {
        skipped.push({ line: r.line, reason: "no title" });
        continue;
      }
      let iso: string | undefined;
      const iso8601 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(r.date);
      const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/.exec(r.date);
      if (iso8601) iso = r.date;
      else if (m) {
        const [a, b] = [Number(m[1]), Number(m[2])];
        const [month, day] = order === "MDY" ? [a, b] : [b, a];
        const year = m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
        if (month >= 1 && month <= 12 && day >= 1 && day <= 31) iso = `${year}-${pad(month)}-${pad(day)}`;
      }
      if (!iso) {
        skipped.push({ line: r.line, reason: `unreadable date "${r.date}"` });
        continue;
      }
      rows.push({ rawTitle: r.title, date: iso, rawDate: r.date, rowKey: hash(`history|${r.title}|${iso}`) });
    }
    return { format: "viewing-history", rows, skipped, dateOrder: { order, proven }, profiles: [] };
  }

  throw new Error("This is not a Netflix viewing-history file: expected columns Title,Date or the ViewingActivity.csv columns.");
}

const SEASON_MARKER =
  /^(?:(season|series|part|volume|vol\.|chapter|book|collection|temporada|staffel|saison)\s+(\d+)|(limited series|miniseries|mini-series))$/i;

export interface ParsedTitle {
  /** Candidate catalog titles, most likely first. */
  candidates: string[];
  episodic: boolean;
  season?: number;
  /** "Season 2", "Limited Series", "Stranger Things 2"… as written. */
  seasonLabel?: string;
  episodeTitle?: string;
}

/**
 * "Ozark: Season 1: Sugarwood" → show "Ozark", season 1, episode "Sugarwood".
 * "Glass Onion: A Knives Out Mystery" → the whole string first (a movie), then "Glass Onion".
 * `episodicPrefixes`: first segments seen in several distinct titles of the same file (see groupHistory).
 */
/**
 * Netflix qualifies some names, "The Office (U.S.)", "Unsolved Mysteries (2020)". Catalogs name them without the
 * qualifier, so the bare name is tried too; when that makes several titles fit, the import asks rather than guesses.
 */
const QUALIFIER = /\s*\(([^()]{1,24})\)$/;
export function parseNetflixTitle(raw: string, episodicPrefixes: ReadonlySet<string> = new Set()): ParsedTitle {
  const p = parseTitleParts(raw, episodicPrefixes);
  const extra = p.candidates.filter((c) => QUALIFIER.test(c)).map((c) => c.replace(QUALIFIER, "").trim()).filter((c) => c && !p.candidates.includes(c));
  return extra.length ? { ...p, candidates: [...p.candidates, ...extra] } : p;
}

function parseTitleParts(raw: string, episodicPrefixes: ReadonlySet<string>): ParsedTitle {
  const segments = raw.split(": ").map((s) => s.trim()).filter(Boolean);
  const markerAt = segments.findIndex((s, i) => i > 0 && SEASON_MARKER.test(s));
  if (markerAt > 0) {
    const m = SEASON_MARKER.exec(segments[markerAt]!)!;
    const rest = segments.slice(markerAt + 1).join(": ");
    return {
      candidates: [segments.slice(0, markerAt).join(": ")],
      episodic: true,
      ...(m[2] ? { season: Number(m[2]) } : m[3] ? { season: 1 } : {}),
      seasonLabel: segments[markerAt]!,
      ...(rest ? { episodeTitle: rest } : {}),
    };
  }
  if (segments.length >= 3 || (segments.length === 2 && episodicPrefixes.has(normalizeTitle(segments[0]!)))) {
    const candidates = [segments[0]!, segments.slice(0, 2).join(": ")];
    if (segments.length >= 3) {
      return { candidates, episodic: true, seasonLabel: segments[1]!, episodeTitle: segments.slice(2).join(": ") };
    }
    return { candidates, episodic: true, episodeTitle: segments[1]! };
  }
  return { candidates: segments.length > 1 ? [raw.trim(), segments[0]!] : [raw.trim()], episodic: false };
}

export interface HistoryGroup {
  /** Normalized key the group is stored under. */
  key: string;
  /** The display name (most likely catalog title). */
  name: string;
  candidates: string[];
  episodic: boolean;
  rows: Array<HistoryRow & { season?: number; seasonLabel?: string; episodeTitle?: string }>;
}

/** Group rows by the title they most likely belong to. */
export function groupHistory(rows: readonly HistoryRow[]): HistoryGroup[] {
  // A first segment that starts several distinct titles is a show ("Black Mirror: Bandersnatch" stays a show
  // when "Black Mirror: Season 1: …" is also in the file).
  const firsts = new Map<string, Set<string>>();
  for (const r of rows) {
    const segs = r.rawTitle.split(": ");
    if (segs.length < 2) continue;
    const k = normalizeTitle(segs[0]!);
    if (!firsts.has(k)) firsts.set(k, new Set());
    firsts.get(k)!.add(r.rawTitle);
  }
  const episodicPrefixes = new Set([...firsts].filter(([, titles]) => titles.size >= 2).map(([k]) => k));
  const groups = new Map<string, HistoryGroup>();
  for (const r of rows) {
    const p = parseNetflixTitle(r.rawTitle, episodicPrefixes);
    const name = p.candidates[0]!;
    const key = `${p.episodic ? "s" : "m"}:${normalizeTitle(name)}`;
    let g = groups.get(key);
    if (!g) {
      g = { key, name, candidates: p.candidates, episodic: p.episodic, rows: [] };
      groups.set(key, g);
    }
    g.rows.push({
      ...r,
      ...(p.season !== undefined ? { season: p.season } : {}),
      ...(p.seasonLabel ? { seasonLabel: p.seasonLabel } : {}),
      ...(p.episodeTitle ? { episodeTitle: p.episodeTitle } : {}),
    });
  }
  for (const g of groups.values()) g.rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return [...groups.values()];
}
