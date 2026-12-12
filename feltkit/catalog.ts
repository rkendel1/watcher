/**
 * The catalog: browse, search, title detail, and on-demand lookups from the sources.
 *
 * Reads come from FeltDB (fast, deterministic, filterable). Sources are contacted only by actions: a live lookup for
 * titles the local catalog does not have yet, and enrichment of one title (episodes, artwork, availability).
 * Everything a source returns goes through ingest (feltkit/_ingest.ts) before anyone sees it, so it has a stable id
 * and recorded provenance.
 */
import { fail, s } from "@feltdb/feltkit";
import { app, availability, episodes, identifiers, sourceStatus, titles, viewingEvents } from "./app.js";
import { api } from "./_generated/api.js";
import { allPersonal, CardSchema, cardFields, personalFor, stateOf, toCard, topTitles, type Card } from "./_cards.js";
import { enrich, tmdbCall, tmdbDetails } from "./_enrich.js";
import { groupByIdentity, ingestIdentity } from "./_ingest.js";
import { SOURCES, httpPort } from "./_http.js";
import { tvmazeEpisodes, tvmazeSearch, tvmazeShow, wikidataDetails, wikidataSearch, type SourceTitle } from "./_sources.js";
import { matchesFilter, type CatalogFilter } from "../shared/catalog.js";
import { GENRES, MOODS } from "../shared/genres.js";
import { AVAILABILITY_BASIS, PROVIDERS, provider } from "../shared/providers.js";
import { normalizeTitle } from "../shared/text.js";

const FilterArgs = {
  kind: s.optional(s.enum(["movie", "series"] as const)),
  genres: s.optional(s.array(s.string())),
  genreMode: s.optional(s.enum(["all", "any"] as const)),
  moods: s.optional(s.array(s.string())),
  yearFrom: s.optional(s.number()),
  yearTo: s.optional(s.number()),
  country: s.optional(s.string()),
  language: s.optional(s.string()),
  person: s.optional(s.string()),
  runtimeMax: s.optional(s.number()),
  runtimeMin: s.optional(s.number()),
  minSeasons: s.optional(s.number()),
  contentRatings: s.optional(s.array(s.string())),
  minRating: s.optional(s.number()),
  providers: s.optional(s.array(s.string())),
  excludeStates: s.optional(s.array(s.string())),
  onlyStates: s.optional(s.array(s.string())),
};

const PageSchema = s.object({
  items: s.array(CardSchema),
  scanned: s.number(),
  nextCursor: s.optional(s.string()),
});

const MAX_SCAN = 12_000;

/**
 * Browse the catalog with any combination of filters. Pages through an index (most known first, or newest first)
 * and keeps the titles that pass, with the caller's own viewing state on each card.
 */
export const discover = app.query({
  access: "catalog.read",
  args: { ...FilterArgs, sort: s.optional(s.enum(["popular", "newest"] as const)), limit: s.optional(s.number({ minimum: 1, maximum: 60 })), cursor: s.optional(s.string()) },
  returns: PageSchema,
  capability: {
    name: "catalog.discover",
    description:
      "Browse movies and series with structured filters (kind, genres, moods, year range, country, language, person, runtime, seasons, content rating, minimum rating on a 0-10 scale, providers, and the caller's own viewing states to keep or exclude). An assistant can translate a natural-language request into these filters.",
  },
  handler: async (ctx, args) => {
    const { sort, limit = 24, cursor, ...filter } = args;
    const userId = ctx.auth.principal?.id ?? null;
    const personal = userId ? await allPersonal(ctx.db, userId) : { library: new Map(), progress: new Map(), watchlist: new Map() };
    const where = filter.kind ? [{ field: "kind", eq: filter.kind }] : [];
    const orderBy = [sort === "newest" ? { field: "year", direction: "desc" as const } : { field: "notability", direction: "desc" as const }];
    const items: Card[] = [];
    let scanned = 0;
    let next: string | undefined = cursor;
    // A cursor may resume mid-page; "skip" counts records of that page already shown.
    let [pageCursor, skip] = next ? decode(next) : [undefined, 0];
    for (;;) {
      const page = await ctx.db.query(titles, { where: where as any, orderBy, limit: 500, ...(pageCursor ? { cursor: pageCursor } : {}) });
      const recs = page.records.slice(skip);
      let taken = skip;
      for (const t of recs) {
        taken++;
        scanned++;
        if (matchesFilter(cardFields(t), filter as CatalogFilter, stateOf(personal, t.id))) {
          items.push(toCard(t, personal));
          if (items.length >= limit) break;
        }
      }
      if (items.length >= limit) {
        next = taken < page.records.length ? encode(pageCursor, taken) : page.nextCursor ? encode(page.nextCursor, 0) : undefined;
        break;
      }
      if (!page.nextCursor || scanned >= MAX_SCAN) {
        next = page.nextCursor && scanned >= MAX_SCAN ? encode(page.nextCursor, 0) : undefined;
        break;
      }
      pageCursor = page.nextCursor;
      skip = 0;
    }
    return { items, scanned, ...(next ? { nextCursor: next } : {}) };
  },
});

function encode(cursor: string | undefined, skip: number): string {
  return `${skip}:${cursor ?? ""}`;
}
function decode(c: string): [string | undefined, number] {
  const i = c.indexOf(":");
  return [c.slice(i + 1) || undefined, Number(c.slice(0, i)) || 0];
}

/** Search the local catalog by title, person, genre or keyword, with the same filters as discover. */
export const search = app.query({
  access: "catalog.read",
  args: { text: s.string({ minLength: 1, maxLength: 120 }), ...FilterArgs, limit: s.optional(s.number({ minimum: 1, maximum: 60 })) },
  returns: s.object({ items: s.array(CardSchema) }),
  capability: { name: "catalog.search", description: "Search movies and series by title, actor, director, genre or keyword, optionally filtered like catalog.discover." },
  handler: async (ctx, { text, limit = 30, ...filter }) => {
    const userId = ctx.auth.principal?.id ?? null;
    const norm = normalizeTitle(text);
    const [exact, original, hits] = await Promise.all([
      norm ? ctx.db.find(titles, { normTitle: norm }, { limit: 20 }) : Promise.resolve([]),
      norm ? ctx.db.find(titles, { normOriginal: norm }, { limit: 20 }) : Promise.resolve([]),
      ctx.db.search(titles, { text, limit: 100 }),
    ]);
    const seen = new Set<string>();
    const all = [...exact, ...original, ...hits].filter((t) => (seen.has(t.id) ? false : (seen.add(t.id), true)));
    const personal = await personalFor(ctx.db, userId, all.map((t) => t.id));
    // Exact title first, then titles containing the words in the title, then by how widely known.
    const words = norm.split(" ").filter(Boolean);
    // A person matches when the whole query is (part of) their name: "christopher nolan" is not Christopher Lloyd + a Nolan.
    const person = (t: Record<string, any>) => [...t.cast, ...t.directors, ...t.creators].some((n: string) => normalizeTitle(n).includes(norm));
    const inTitle = (t: Record<string, any>) => words.every((w) => t.normTitle.includes(w) || (t.normOriginal ?? "").includes(w));
    const score = (t: Record<string, any>) => (t.normTitle === norm ? 1000 : 0) + (person(t) ? 500 : 0) + (inTitle(t) ? 100 : 0) + Math.log10(1 + t.notability) * 10;
    // Several words that only matched separately (across title, people and genres) are noise when better hits exist.
    const strong = all.filter((t) => words.length < 2 || inTitle(t) || person(t));
    const pool = strong.length ? strong : all;
    const items = pool
      .filter((t) => matchesFilter(cardFields(t), filter as CatalogFilter, stateOf(personal, t.id)))
      .sort((a, b) => score(b) - score(a))
      .slice(0, limit)
      .map((t) => toCard(t, personal));
    return { items };
  },
});

/** One title with everything the detail screen shows. */
export const title = app.query({
  access: "catalog.read",
  args: { id: s.string() },
  handler: async (ctx, { id }) => {
    const t = await ctx.db.get(titles, id);
    if (!t) fail("NOT_FOUND", "That title is not in the catalog.");
    const userId = ctx.auth.principal?.id ?? null;
    const [avail, eps, ids] = await Promise.all([ctx.db.find(availability, { titleId: id }), ctx.db.find(episodes, { titleId: id }), ctx.db.find(identifiers, { titleId: id })]);
    const personal = await personalFor(ctx.db, userId, [id]);
    const history = userId ? await ctx.db.find(viewingEvents, { userId, titleId: id }) : [];
    history.sort((a, b) => (a.watchedOn < b.watchedOn ? 1 : -1));

    // Related: same kind, most shared genres and moods among the 600 best-known titles of that kind.
    const pool = await ctx.db.query(titles, { where: [{ field: "kind", eq: t.kind }], orderBy: [{ field: "notability", direction: "desc" }], limit: 600 });
    const g = new Set(t.genres);
    const related = pool.records
      .filter((r) => r.id !== id && r.genres.some((x) => g.has(x)))
      .map((r) => ({ r, score: r.genres.filter((x) => g.has(x)).length * 2 + r.moods.filter((x) => t.moods.includes(x)).length + Math.log10(1 + r.notability) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 10)
      .map((x) => x.r);
    const relatedPersonal = await personalFor(ctx.db, userId, related.map((r) => r.id));

    return {
      title: t,
      card: toCard(t, personal),
      availability: avail.map((a) => {
        const def = provider(a.provider);
        const launch = a.launchUrl ? { url: a.launchUrl, kind: a.launchKind ?? "aggregator" } : def ? { url: def.searchUrl(t.title), kind: "provider-search" } : null;
        return { ...a, providerName: def?.name ?? a.provider, color: def?.color ?? "#888", basisText: AVAILABILITY_BASIS[a.basis] ?? a.basis, launch };
      }),
      seasons: [...new Set(eps.map((e) => e.season))].sort((a, b) => a - b).map((season) => ({
        season,
        episodes: eps.filter((e) => e.season === season).sort((a, b) => a.number - b.number).map((e) => ({ number: e.number, name: e.name, airdate: e.airdate ?? null, runtime: e.runtime ?? null })),
      })),
      identifiers: ids.map((i) => ({ scheme: i.scheme, value: i.value })),
      library: personal.library.get(id) ?? null,
      progress: personal.progress.get(id) ?? null,
      watchlist: personal.watchlist.get(id) ?? null,
      history: history.slice(0, 50),
      related: related.map((r) => toCard(r, relatedPersonal)),
    };
  },
});

/** Filter vocabulary for the Discover screen, from what the catalog actually holds. */
export const facets = app.query({
  access: "catalog.read",
  handler: async (ctx) => {
    const sample = { records: await topTitles(ctx.db, 3000) };
    const count = (pick: (t: Record<string, any>) => string[]) => {
      const m = new Map<string, number>();
      for (const t of sample.records) for (const v of pick(t)) m.set(v, (m.get(v) ?? 0) + 1);
      return [...m].sort((a, b) => b[1] - a[1]).map(([value, n]) => ({ value, n }));
    };
    const [total, movies, series, status] = await Promise.all([ctx.db.count(titles, {}), ctx.db.count(titles, { kind: "movie" }), ctx.db.count(titles, { kind: "series" }), ctx.db.find(sourceStatus, {})]);
    return {
      genres: GENRES.filter((g) => sample.records.some((t) => t.genres.includes(g))),
      moods: MOODS,
      countries: count((t) => t.countries).slice(0, 40),
      languages: count((t) => t.languages).slice(0, 40),
      contentRatings: count((t) => (t.contentRating ? [t.contentRating] : [])).slice(0, 12),
      providers: PROVIDERS.map((p) => ({ id: p.id, name: p.name, color: p.color, capabilities: p.capabilities })),
      counts: { total, movies, series },
      sources: status,
    };
  },
});

// ── Source access (actions) ────────────────────────────────────────────────────────────────────────────────────

/** Internal: commit source records to the catalog. Only actions in this app call it; no client can. */
export const ingest = app.mutation({
  access: "catalog.read",
  visibility: "internal",
  args: { payload: s.string() },
  handler: async (ctx, { payload }) => {
    const groups = JSON.parse(payload) as SourceTitle[][];
    const now = Date.now();
    const ids: string[] = [];
    for (const g of groups) ids.push(await ingestIdentity(ctx, g, now));
    return ids;
  },
});

export const saveEpisodes = app.mutation({
  access: "catalog.read",
  visibility: "internal",
  args: { titleId: s.string(), source: s.string(), payload: s.string() },
  handler: async (ctx, { titleId, source, payload }) => {
    const list = JSON.parse(payload) as Array<{ season: number; number: number; name: string; airdate?: string; runtime?: number }>;
    const existing = new Map((await ctx.db.find(episodes, { titleId })).map((e) => [`${e.season}:${e.number}`, e]));
    for (const e of list) {
      const row = { titleId, season: e.season, number: e.number, name: e.name, source, ...(e.airdate ? { airdate: e.airdate } : {}), ...(e.runtime ? { runtime: e.runtime } : {}) };
      const cur = existing.get(`${e.season}:${e.number}`);
      if (cur) await ctx.db.replace(episodes, cur.id, row);
      else await ctx.db.insert(episodes, row);
    }
    return list.length;
  },
});

export const recordSourceStatus = app.mutation({
  access: "catalog.read",
  visibility: "internal",
  args: { source: s.string(), state: s.enum(["ok", "not_configured", "error"] as const), detail: s.string() },
  handler: async (ctx, { source, state, detail }) => {
    const [cur] = await ctx.db.find(sourceStatus, { source }, { limit: 1 });
    const row = { source, state, detail: detail.slice(0, 300), checkedAt: Date.now() };
    if (cur) await ctx.db.replace(sourceStatus, cur.id, row);
    else await ctx.db.insert(sourceStatus, row);
  },
});

/**
 * Look titles up at the sources (Wikidata; TVmaze for series; TMDB when configured) and add them to the catalog.
 * For searches the local catalog cannot answer — including titles not on Netflix.
 */
export const lookup = app.action({
  access: "catalog.lookup",
  args: { text: s.string({ minLength: 2, maxLength: 120 }) },
  quota: [{ per: "principal", limit: 20, windowMs: 60_000 }],
  handler: async (ctx, { text }) => {
    const http = httpPort(ctx);
    const failures: string[] = [];
    const [wd, tv] = await Promise.all([
      wikidataSearch(http, SOURCES.sparql, text, 10).catch((e) => (failures.push(`Wikidata: ${(e as Error).message}`), [] as SourceTitle[])),
      tvmazeSearch(http, SOURCES.tvmaze, text).catch((e) => (failures.push(`TVmaze: ${(e as Error).message}`), [] as SourceTitle[])),
    ]);
    // TVmaze search hits join a Wikidata identity through shared ids (IMDb/TVmaze); unmatched ones stand alone
    // only if they look like the query (TVmaze search is fuzzy).
    const norm = normalizeTitle(text);
    const tvKeep = tv.filter((t) => wd.some((w) => w.ids.tvmaze === t.ids.tvmaze || (t.ids.imdb && w.ids.imdb === t.ids.imdb)) || normalizeTitle(t.title).includes(norm));
    let records: SourceTitle[] = [...wd, ...tvKeep];
    const tmdbHits = await tmdbCall(ctx, "search", { query: text, include_adult: "false" });
    if (tmdbHits?.results) {
      for (const h of (tmdbHits.results as any[]).filter((x) => x.media_type === "movie" || x.media_type === "tv").slice(0, 6)) {
        const d = await tmdbDetails(ctx, { kind: h.media_type === "tv" ? "series" : "movie", ids: h.media_type === "tv" ? { tmdbTv: String(h.id) } : { tmdbMovie: String(h.id) } });
        if (d) records.push(d);
      }
    }
    // TVmaze details (cast, seasons) for the series found on Wikidata.
    records = [...records, ...(await enrich(ctx, wd.filter((w) => w.kind === "series" && w.ids.tvmaze && !tvKeep.some((t) => t.ids.tvmaze === w.ids.tvmaze)), { tmdb: false })).filter((r) => r.source === "tvmaze")];
    const ids: string[] = records.length ? await ctx.runMutation(api.catalog.ingest, { payload: JSON.stringify(groupByIdentity(records)) }) : [];
    if (!wd.length && !tv.length && failures.length) fail("UNAVAILABLE", `The catalog sources could not be reached: ${failures.join("; ")}`);
    return { titleIds: [...new Set(ids)], failures };
  },
});

/** Refresh one title from its sources: TVmaze details and episodes for series, TMDB when configured. */
export const refresh = app.action({
  access: "catalog.lookup",
  args: { id: s.string() },
  quota: [{ per: "principal", limit: 30, windowMs: 60_000 }],
  handler: async (ctx, { id }) => {
    const detail = await ctx.runQuery(api.catalog.title, { id });
    const ids = Object.fromEntries(detail.identifiers.map((i: { scheme: string; value: string }) => [i.scheme, i.value])) as Record<string, string>;
    const http = httpPort(ctx);
    const records: SourceTitle[] = [];
    if (ids.wikidata) records.push(...(await wikidataDetails(http, SOURCES.sparql, [ids.wikidata])));
    const base = records[0] ?? ({ kind: detail.title.kind, ids: { ...(ids.tvmaze ? { tvmaze: ids.tvmaze } : {}), ...(ids.tmdbMovie ? { tmdbMovie: ids.tmdbMovie } : {}), ...(ids.tmdbTv ? { tmdbTv: ids.tmdbTv } : {}) } } as SourceTitle);
    const enriched = await enrich(ctx, [base], { tmdb: true });
    const fresh = enriched.filter((r) => r.source);
    if (fresh.length) await ctx.runMutation(api.catalog.ingest, { payload: JSON.stringify([fresh]) });
    let episodeCount = 0;
    const tvmazeId = ids.tvmaze ?? fresh.find((r) => r.ids.tvmaze)?.ids.tvmaze;
    if (detail.title.kind === "series" && tvmazeId) {
      const eps = await tvmazeEpisodes(http, SOURCES.tvmaze, tvmazeId);
      episodeCount = (await ctx.runMutation(api.catalog.saveEpisodes, { titleId: id, source: "tvmaze", payload: JSON.stringify(eps) })) as number;
    }
    return { sources: [...new Set(fresh.map((r) => r.source))], episodes: episodeCount };
  },
});

/** Check whether each source answers now, and record it (Settings shows the result). */
export const checkSources = app.action({
  access: "catalog.lookup",
  handler: async (ctx) => {
    const http = httpPort(ctx);
    const results: Record<string, string> = {};
    for (const [source, probe] of [
      ["wikidata", () => wikidataDetails(http, SOURCES.sparql, ["Q84712797"])],
      ["tvmaze", () => tvmazeShow(http, SOURCES.tvmaze, "13417")],
    ] as const) {
      try {
        const r = await probe();
        const ok = Array.isArray(r) ? r.length > 0 : !!r;
        await ctx.runMutation(api.catalog.recordSourceStatus, { source, state: ok ? "ok" : "error", detail: ok ? "Answered a probe request." : "Answered, but without the expected record." });
        results[source] = ok ? "ok" : "error";
      } catch (e) {
        await ctx.runMutation(api.catalog.recordSourceStatus, { source, state: "error", detail: (e as Error).message });
        results[source] = "error";
      }
    }
    const conf = await tmdbCall(ctx, "configuration", {});
    if (conf) await ctx.runMutation(api.catalog.recordSourceStatus, { source: "tmdb", state: "ok", detail: "TMDB key accepted." });
    results.tmdb = conf ? "ok" : "not_configured";
    return results;
  },
});

