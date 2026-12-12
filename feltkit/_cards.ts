/**
 * Catalog cards with the caller's own viewing state, so no screen has to open a title to know whether it has been
 * started or watched. Every read of personal data here is filtered by the caller's principal id.
 */
import { s, type QueryCtx, type MutationCtx } from "@feltdb/feltkit";
import { library, progress, watchlist, titles } from "./app.js";
import type { CardFields } from "../shared/catalog.js";
import type { ViewingState } from "../shared/domain.js";

type Reader = QueryCtx["db"] | MutationCtx["db"];
export type Title = Awaited<ReturnType<Reader["get"]>> & Record<string, any>;

export const CardSchema = s.object({
  id: s.string(),
  kind: s.enum(["movie", "series"] as const),
  title: s.string(),
  year: s.optional(s.number()),
  genres: s.array(s.string()),
  moods: s.array(s.string()),
  posterUrl: s.optional(s.string()),
  runtimeMinutes: s.optional(s.number()),
  seasons: s.optional(s.number()),
  contentRating: s.optional(s.string()),
  ratingValue: s.optional(s.number()),
  ratingScale: s.optional(s.number()),
  ratingSource: s.optional(s.string()),
  providers: s.array(s.string()),
  netflixListed: s.boolean(),
  state: s.optional(s.string()),
  stateBasis: s.optional(s.string()),
  progress: s.optional(
    s.object({ season: s.optional(s.number()), episode: s.optional(s.number()), episodeTitle: s.optional(s.string()), percent: s.optional(s.number()), runtimeMinutes: s.optional(s.number()) }),
  ),
  onWatchlist: s.boolean(),
  reasons: s.optional(s.array(s.string())),
});

export type Card = {
  id: string;
  kind: "movie" | "series";
  title: string;
  year?: number;
  genres: string[];
  moods: string[];
  posterUrl?: string;
  runtimeMinutes?: number;
  seasons?: number;
  contentRating?: string;
  ratingValue?: number;
  ratingScale?: number;
  ratingSource?: string;
  providers: string[];
  netflixListed: boolean;
  state?: string;
  stateBasis?: string;
  progress?: { season?: number; episode?: number; episodeTitle?: string; percent?: number; runtimeMinutes?: number };
  onWatchlist: boolean;
  reasons?: string[];
};

export interface Personal {
  library: Map<string, Record<string, any>>;
  progress: Map<string, Record<string, any>>;
  watchlist: Map<string, Record<string, any>>;
}

/** The caller's records for these titles (256 per `in` read, as FeltDB allows). */
export async function personalFor(db: Reader, userId: string | null, titleIds: readonly string[]): Promise<Personal> {
  const out: Personal = { library: new Map(), progress: new Map(), watchlist: new Map() };
  if (!userId || !titleIds.length) return out;
  const ids = [...new Set(titleIds)];
  for (let i = 0; i < ids.length; i += 256) {
    const chunk = ids.slice(i, i + 256);
    const where = [{ field: "userId", eq: userId }, { field: "titleId", in: chunk }] as any;
    const [l, p, w] = await Promise.all([
      db.query(library, { where, limit: 1000 }),
      db.query(progress, { where, limit: 1000 }),
      db.query(watchlist, { where, limit: 1000 }),
    ]);
    for (const r of l.records) out.library.set(r.titleId, r);
    for (const r of p.records) out.progress.set(r.titleId, r);
    for (const r of w.records) out.watchlist.set(r.titleId, r);
  }
  return out;
}

/** Everything the caller has in their library (small: one record per title they touched). */
export async function allPersonal(db: Reader, userId: string): Promise<Personal> {
  const [l, p, w] = await Promise.all([db.find(library, { userId }), db.find(progress, { userId }), db.find(watchlist, { userId })]);
  return {
    library: new Map(l.map((r) => [r.titleId, r])),
    progress: new Map(p.map((r) => [r.titleId, r])),
    watchlist: new Map(w.map((r) => [r.titleId, r])),
  };
}

export function stateOf(p: Personal, titleId: string): ViewingState | undefined {
  return p.library.get(titleId)?.state as ViewingState | undefined;
}

export function toCard(t: Record<string, any>, p: Personal, reasons?: string[]): Card {
  const lib = p.library.get(t.id);
  const prog = p.progress.get(t.id);
  const card: Card = {
    id: t.id,
    kind: t.kind,
    title: t.title,
    genres: t.genres,
    moods: t.moods,
    providers: t.providers,
    netflixListed: t.netflixListed,
    onWatchlist: p.watchlist.has(t.id),
  };
  for (const f of ["year", "posterUrl", "runtimeMinutes", "seasons", "contentRating", "ratingValue", "ratingScale", "ratingSource"] as const) {
    if (t[f] !== undefined) (card as any)[f] = t[f];
  }
  if (lib) {
    card.state = lib.state;
    card.stateBasis = lib.basis;
  }
  if (prog) {
    const pr: NonNullable<Card["progress"]> = {};
    for (const f of ["season", "episode", "episodeTitle", "percent"] as const) if (prog[f] !== undefined) (pr as any)[f] = prog[f];
    if (t.runtimeMinutes !== undefined) pr.runtimeMinutes = t.runtimeMinutes;
    card.progress = pr;
  }
  if (reasons?.length) card.reasons = reasons;
  return card;
}

export function cardFields(t: Record<string, any>): CardFields {
  return {
    id: t.id,
    kind: t.kind,
    title: t.title,
    genres: t.genres,
    moods: t.moods,
    cast: t.cast,
    directors: [...t.directors, ...t.creators],
    countries: t.countries,
    languages: t.languages,
    providers: t.providers,
    notability: t.notability,
    ...(t.year !== undefined ? { year: t.year } : {}),
    ...(t.runtimeMinutes !== undefined ? { runtimeMinutes: t.runtimeMinutes } : {}),
    ...(t.seasons !== undefined ? { seasons: t.seasons } : {}),
    ...(t.contentRating !== undefined ? { contentRating: t.contentRating } : {}),
    ...(t.ratingValue !== undefined ? { ratingValue: t.ratingValue, ratingScale: t.ratingScale } : {}),
  };
}

export async function titlesByIds(db: Reader, ids: readonly string[]): Promise<Map<string, Record<string, any>>> {
  const out = new Map<string, Record<string, any>>();
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += 256) {
    const page = await db.query(titles, { where: [{ field: "id", in: unique.slice(i, i + 256) }] as any, limit: 1000 });
    for (const t of page.records) out.set(t.id, t);
  }
  return out;
}

/** The caller's principal id, or a refusal. */
export function me(ctx: { auth: { requirePrincipal(): { id: string } } }): string {
  return ctx.auth.requirePrincipal().id;
}

/** The `n` best-known titles (optionally of one kind), paging FeltDB's 1000-record query pages. */
export async function topTitles(db: Reader, n: number, kind?: "movie" | "series"): Promise<Array<Record<string, any>>> {
  const out: Array<Record<string, any>> = [];
  let cursor: string | undefined;
  while (out.length < n) {
    const page = await db.query(titles, {
      where: (kind ? [{ field: "kind", eq: kind }] : []) as any,
      orderBy: [{ field: "notability", direction: "desc" }],
      limit: Math.min(1000, n - out.length),
      ...(cursor ? { cursor } : {}),
    });
    out.push(...page.records);
    if (!page.nextCursor) break;
    cursor = page.nextCursor;
  }
  return out;
}
