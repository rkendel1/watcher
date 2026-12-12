/**
 * Catalog filtering and the deterministic recommendation engine. Pure functions over title cards and the person's
 * own state, run on the server; shared so the rules are one copy.
 */
import type { Kind, ViewingState } from "./domain.js";

/** What a catalog card carries. A subset of the stored title. */
export interface CardFields {
  id: string;
  kind: Kind;
  title: string;
  year?: number;
  genres: string[];
  moods: string[];
  cast: string[];
  directors: string[];
  countries: string[];
  languages: string[];
  runtimeMinutes?: number;
  seasons?: number;
  contentRating?: string;
  ratingValue?: number;
  ratingScale?: number;
  providers: string[];
  notability: number;
}

export interface CatalogFilter {
  kind?: Kind;
  genres?: string[];
  /** all (default) or any */
  genreMode?: "all" | "any";
  moods?: string[];
  yearFrom?: number;
  yearTo?: number;
  country?: string;
  language?: string;
  person?: string;
  runtimeMax?: number;
  runtimeMin?: number;
  minSeasons?: number;
  contentRatings?: string[];
  /** On a 0–10 scale. */
  minRating?: number;
  providers?: string[];
  /** Exclude titles in these personal states. "started" means in_progress or paused. */
  excludeStates?: Array<ViewingState | "started">;
  /** Keep only these personal states. */
  onlyStates?: ViewingState[];
}

export function rating10(c: Pick<CardFields, "ratingValue" | "ratingScale">): number | undefined {
  if (c.ratingValue === undefined || !c.ratingScale) return undefined;
  return (c.ratingValue / c.ratingScale) * 10;
}

function lower(xs: readonly string[]): string[] {
  return xs.map((x) => x.toLowerCase());
}

export function matchesFilter(c: CardFields, f: CatalogFilter, state: ViewingState | undefined): boolean {
  if (f.kind && c.kind !== f.kind) return false;
  if (f.genres?.length) {
    const has = (g: string) => c.genres.includes(g);
    if ((f.genreMode ?? "all") === "all" ? !f.genres.every(has) : !f.genres.some(has)) return false;
  }
  if (f.moods?.length && !f.moods.some((m) => c.moods.includes(m))) return false;
  if (f.yearFrom !== undefined && (c.year === undefined || c.year < f.yearFrom)) return false;
  if (f.yearTo !== undefined && (c.year === undefined || c.year > f.yearTo)) return false;
  if (f.country && !lower(c.countries).includes(f.country.toLowerCase())) return false;
  if (f.language && !lower(c.languages).includes(f.language.toLowerCase())) return false;
  if (f.person) {
    const p = f.person.toLowerCase();
    if (![...c.cast, ...c.directors].some((n) => n.toLowerCase().includes(p))) return false;
  }
  if (f.runtimeMax !== undefined && (c.runtimeMinutes === undefined || c.runtimeMinutes > f.runtimeMax)) return false;
  if (f.runtimeMin !== undefined && (c.runtimeMinutes === undefined || c.runtimeMinutes < f.runtimeMin)) return false;
  if (f.minSeasons !== undefined && (c.seasons === undefined || c.seasons < f.minSeasons)) return false;
  if (f.contentRatings?.length && (!c.contentRating || !f.contentRatings.includes(c.contentRating))) return false;
  if (f.minRating !== undefined) {
    const r = rating10(c);
    if (r === undefined || r < f.minRating) return false;
  }
  if (f.providers?.length && !f.providers.some((p) => c.providers.includes(p))) return false;
  const s = state ?? "not_started";
  if (f.onlyStates?.length && !f.onlyStates.includes(s)) return false;
  if (f.excludeStates?.length) {
    for (const x of f.excludeStates) {
      if (x === "started" ? s === "in_progress" || s === "paused" : s === x) return false;
    }
  }
  return true;
}

// ── Recommendations ────────────────────────────────────────────────────────────────────────────────────────────

export interface Preferences {
  genres: string[];
  dislikedGenres: string[];
  moods: string[];
  providers: string[];
  runtimeMax?: number;
}

export interface PersonalSignal {
  titleId: string;
  state: ViewingState;
  /** 1–10 */
  rating?: number;
  liked?: "like" | "dislike";
  genres: string[];
  onWatchlist?: boolean;
}

export interface RecommendRequest {
  kind?: Kind;
  providers?: string[];
  genres?: string[];
  moods?: string[];
  runtimeMax?: number;
  count: number;
  includeRewatch?: boolean;
  includeAbandoned?: boolean;
  /** Keep titles already started (in progress / paused). Off by default: Continue Watching shows those. */
  includeStarted?: boolean;
  /** Current year, for recency. Passed in so the function stays pure. */
  year: number;
}

export interface Recommendation {
  id: string;
  score: number;
  reasons: string[];
}

/** Genre affinity from stated preferences (strong) and personal ratings / likes (learned). */
export function genreAffinity(prefs: Preferences, signals: readonly PersonalSignal[]): Map<string, number> {
  const a = new Map<string, number>();
  const add = (g: string, w: number) => a.set(g, (a.get(g) ?? 0) + w);
  for (const g of prefs.genres) add(g, 2);
  for (const g of prefs.dislikedGenres) add(g, -3);
  for (const s of signals) {
    const positive = s.liked === "like" || (s.rating !== undefined && s.rating >= 8) || (s.state === "completed" && s.rating === undefined && s.liked === undefined);
    const negative = s.liked === "dislike" || (s.rating !== undefined && s.rating <= 4) || s.state === "abandoned";
    const w = positive ? (s.liked === "like" || (s.rating ?? 0) >= 8 ? 0.6 : 0.25) : negative ? -0.6 : 0;
    if (w) for (const g of s.genres) add(g, w);
  }
  // Learned weights are capped so a few ratings cannot outweigh stated preferences.
  for (const [g, w] of a) a.set(g, Math.max(-4, Math.min(4, w)));
  return a;
}

export function recommend(
  cards: readonly CardFields[],
  signals: readonly PersonalSignal[],
  prefs: Preferences,
  req: RecommendRequest,
): Recommendation[] {
  const byId = new Map(signals.map((s) => [s.titleId, s]));
  const affinity = genreAffinity(prefs, signals);
  const providers = req.providers?.length ? req.providers : prefs.providers;
  const runtimeMax = req.runtimeMax ?? prefs.runtimeMax;
  const scored: Array<Recommendation & { primary: string }> = [];

  for (const c of cards) {
    const sig = byId.get(c.id);
    const state = sig?.state ?? "not_started";
    // Exclusions: never recommend what the person has ruled out or already finished, unless asked.
    if (state === "not_interested") continue;
    if (state === "completed" && !req.includeRewatch) continue;
    if (state === "abandoned" && !req.includeAbandoned) continue;
    if ((state === "in_progress" || state === "paused") && !req.includeStarted) continue;
    if (sig?.liked === "dislike") continue;
    if (req.kind && c.kind !== req.kind) continue;
    if (req.genres?.length && !req.genres.some((g) => c.genres.includes(g))) continue;
    if (req.moods?.length && !req.moods.some((m) => c.moods.includes(m))) continue;
    if (req.providers?.length && !req.providers.some((p) => c.providers.includes(p))) continue;
    if (runtimeMax !== undefined && c.kind === "movie" && c.runtimeMinutes !== undefined && c.runtimeMinutes > runtimeMax) continue;
    if (prefs.dislikedGenres.length && c.genres.some((g) => prefs.dislikedGenres.includes(g)) && !req.genres?.length) continue;

    const parts: Array<[number, string]> = [];
    const liked = c.genres.map((g) => [g, affinity.get(g) ?? 0] as const).filter(([, w]) => w > 0).sort((a, b) => b[1] - a[1]);
    const genreScore = c.genres.reduce((s, g) => s + (affinity.get(g) ?? 0), 0);
    if (genreScore) parts.push([genreScore * 1.5, liked.length ? `Because you like ${liked.slice(0, 2).map(([g]) => g).join(" and ")}` : ""]);
    if (req.moods?.length) {
      const m = req.moods.filter((x) => c.moods.includes(x));
      parts.push([2, `${m.join(", ")} (mood inferred from genre)`]);
    } else if (prefs.moods.some((m) => c.moods.includes(m))) {
      parts.push([1, `Fits your ${prefs.moods.filter((m) => c.moods.includes(m)).slice(0, 2).join(" / ").toLowerCase()} mood`]);
    }
    if (sig?.onWatchlist) parts.push([3, "On your watchlist"]);
    const r = rating10(c);
    if (r !== undefined) parts.push([(r - 6) * 0.8, r >= 7.5 ? `Rated ${r.toFixed(1)}/10` : ""]);
    parts.push([Math.log10(1 + c.notability) * 1.2, c.notability >= 60 ? "Widely known" : ""]);
    if (c.year !== undefined && c.year >= req.year - 2) parts.push([1, c.year >= req.year - 1 ? "New" : "Recent"]);
    const avail = providers.filter((p) => c.providers.includes(p));
    if (avail.length) parts.push([1.5, `On ${avail.map(providerName).join(", ")}`]);
    if (state === "completed") parts.push([-1, "Rewatch"]);

    const score = parts.reduce((s, [w]) => s + w, 0);
    const reasons = parts.filter(([w, why]) => why && w > 0).sort((a, b) => b[0] - a[0]).map(([, why]) => why);
    if (state === "completed") reasons.push("Rewatch");
    scored.push({ id: c.id, score, reasons: reasons.slice(0, 3), primary: c.genres[0] ?? "" });
  }

  scored.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
  // A short, varied list: at most two picks sharing a primary genre.
  const out: Recommendation[] = [];
  const perGenre = new Map<string, number>();
  for (const s of scored) {
    const n = perGenre.get(s.primary) ?? 0;
    if (s.primary && n >= 2) continue;
    perGenre.set(s.primary, n + 1);
    out.push({ id: s.id, score: Math.round(s.score * 100) / 100, reasons: s.reasons });
    if (out.length >= req.count) break;
  }
  return out;
}

function providerName(id: string): string {
  return id === "netflix" ? "Netflix" : id === "prime" ? "Prime Video" : id === "disney" ? "Disney+" : id === "appletv" ? "Apple TV+" : id.charAt(0).toUpperCase() + id.slice(1);
}
