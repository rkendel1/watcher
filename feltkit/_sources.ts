/**
 * Catalog source adapters. Each turns one source's responses into SourceTitle records; none of them stores anything.
 *
 *  - Wikidata (CC0, keyless): identity backbone. Titles with a Netflix title ID (P1874) are enumerated for the Netflix
 *    catalog; cross-references (IMDb, TMDB, TVmaze) give one content identity across sources.
 *  - TVmaze (CC BY-SA, keyless): series artwork, seasons, episodes, community rating.
 *  - TMDB (API key; JustWatch availability): posters, ratings, per-region provider availability. Optional: active only
 *    when `credential-ref:tmdb` is set. See feltkit/catalog.ts for how it is called (an app.integration).
 *
 * Network access goes through an HttpPort the caller supplies (FeltKit's ctx.fetch in the app), so adapters are
 * testable and never pick their own transport.
 */
import { canonicalGenres, inferMoods, subgenreLabel, TMDB_GENRES } from "../shared/genres.js";
import { providerForTmdb } from "../shared/providers.js";

export type HttpPort = (url: string, init?: { headers?: Record<string, string> }) => Promise<Response>;

/** Wikimedia asks for an identifying User-Agent; requests without one are refused (403). */
export const USER_AGENT = "Watchwell/0.1 (https://github.com/rkendel1/watcher; catalog sync)";

export type SourceId = "wikidata" | "tvmaze" | "tmdb";

export interface SourceAvailability {
  provider: string;
  region: string;
  /** subscription | ads | free | rent | buy | listing (a title page exists; availability not verified) */
  type: "subscription" | "ads" | "free" | "rent" | "buy" | "listing";
  launchUrl?: string;
  launchKind?: "direct" | "provider-search" | "aggregator";
  basis: "wikidata-netflix-id" | "tmdb-justwatch";
  providerTitleId?: string;
}

export interface SourceTitle {
  source: SourceId;
  sourceRef: string;
  kind: "movie" | "series";
  title: string;
  originalTitle?: string;
  description?: string;
  year?: number;
  releaseDate?: string;
  genreLabels: string[];
  cast: string[];
  directors: string[];
  creators: string[];
  countries: string[];
  languages: string[];
  runtimeMinutes?: number;
  seasons?: number;
  episodes?: number;
  contentRating?: string;
  posterUrl?: string;
  backdropUrl?: string;
  rating?: { value: number; scale: number; source: string; votes?: number };
  notability?: number;
  status?: string;
  ids: { wikidata?: string; imdb?: string; tmdbMovie?: string; tmdbTv?: string; tvmaze?: string; netflix?: string[] };
  availability: SourceAvailability[];
}

export class SourceError extends Error {
  constructor(
    readonly source: SourceId,
    message: string,
    readonly status?: number,
  ) {
    super(`${source}: ${message}`);
  }
}

async function getJson(http: HttpPort, source: SourceId, url: string, headers: Record<string, string> = {}): Promise<unknown> {
  const res = await http(url, { headers: { "user-agent": USER_AGENT, accept: "application/json", ...headers } });
  if (res.status === 404) return null;
  if (!res.ok) throw new SourceError(source, `HTTP ${res.status} for ${new URL(url).pathname}`, res.status);
  return res.json();
}

// ── Wikidata ───────────────────────────────────────────────────────────────────────────────────────────────────

export const WIKIDATA_TYPES: Record<string, "movie" | "series"> = {
  Q11424: "movie", // film
  Q506240: "movie", // television film
  Q202866: "movie", // animated film
  Q93204: "movie", // documentary film
  Q20650540: "movie", // anime film
  Q1261214: "movie", // television special
  Q5398426: "series", // television series
  Q63952888: "series", // anime television series
  Q117467246: "series", // animated television series
  Q581714: "series", // animated series
  Q1259759: "series", // miniseries
  Q15416: "series", // television program
  Q526877: "series", // web series
  Q1366112: "series", // drama television series
};

const TYPE_VALUES = Object.keys(WIKIDATA_TYPES).map((q) => `wd:${q}`).join(" ");

type Binding = Record<string, { value: string } | undefined>;

async function sparql(http: HttpPort, endpoint: string, query: string): Promise<Binding[]> {
  const url = new URL(endpoint);
  url.searchParams.set("query", query);
  url.searchParams.set("format", "json");
  const body = (await getJson(http, "wikidata", url.toString(), { accept: "application/sparql-results+json" })) as {
    results?: { bindings?: Binding[] };
  } | null;
  return body?.results?.bindings ?? [];
}

const qid = (iri: string | undefined) => (iri ? iri.slice(iri.lastIndexOf("/") + 1) : "");

export interface NetflixListing {
  qid: string;
  kind: "movie" | "series";
  netflixIds: string[];
  sitelinks: number;
}

/** Every film/series on Wikidata with a Netflix title ID, most notable first. One query (~33k rows). */
export async function wikidataNetflixListings(http: HttpPort, endpoint: string): Promise<NetflixListing[]> {
  const rows = await sparql(
    http,
    endpoint,
    `SELECT ?item ?nf ?type ?sl WHERE { VALUES ?type { ${TYPE_VALUES} } ?item wdt:P1874 ?nf; wdt:P31 ?type; wikibase:sitelinks ?sl. }`,
  );
  const byQid = new Map<string, NetflixListing>();
  for (const r of rows) {
    const id = qid(r.item?.value);
    const kind = WIKIDATA_TYPES[qid(r.type?.value)];
    if (!id || !kind) continue;
    let l = byQid.get(id);
    if (!l) {
      l = { qid: id, kind, netflixIds: [], sitelinks: Number(r.sl?.value ?? 0) };
      byQid.set(id, l);
    }
    // A title that is both a film and a series item is rare; series wins (it is how Netflix presents it).
    if (kind === "series") l.kind = "series";
    const nf = r.nf?.value;
    if (nf && !l.netflixIds.includes(nf)) l.netflixIds.push(nf);
  }
  return [...byQid.values()].sort((a, b) => b.sitelinks - a.sitelinks || (a.qid < b.qid ? -1 : 1));
}

/** Properties read per item. Literal ones come back as values; entity ones as labels. */
const PROPS: Array<[string, string]> = [
  ["P31", "type"],
  ["P136", "genre"],
  ["P161", "cast"],
  ["P57", "director"],
  ["P170", "creator"],
  ["P495", "country"],
  ["P364", "language"],
  ["P1657", "mpaa"],
  ["P1874", "netflix"],
  ["P345", "imdb"],
  ["P4947", "tmdbMovie"],
  ["P4983", "tmdbTv"],
  ["P8600", "tvmaze"],
  ["P577", "date"],
  ["P580", "start"],
  ["P2047", "duration"],
  ["P2437", "seasons"],
  ["P1113", "episodes"],
  ["P1476", "originalTitle"],
];

/**
 * Details for up to ~100 items in one query. A UNION over properties returns (item, prop, value) rows — the sum of
 * values, not their product, so many-valued properties (cast) do not multiply the result.
 */
export async function wikidataDetails(http: HttpPort, endpoint: string, qids: readonly string[]): Promise<SourceTitle[]> {
  if (!qids.length) return [];
  const values = qids.map((q) => `wd:${q}`).join(" ");
  const unions = PROPS.map(([p, name]) => `{ ?item wdt:${p} ?val. BIND("${name}" AS ?prop) }`).join(" UNION ");
  // Labels: Wikidata now keeps many labels only under "mul" (default for all languages) with no "en" copy, so read
  // both and prefer "en". Reading "en" alone silently drops those items and the names of their people.
  const query = `SELECT ?item ?prop ?val ?valLabel ?valMul WHERE {
  VALUES ?item { ${values} }
  { ${unions} UNION { ?item rdfs:label ?val. FILTER(LANG(?val) = "en") BIND("label" AS ?prop) }
    UNION { ?item rdfs:label ?val. FILTER(LANG(?val) = "mul") BIND("labelMul" AS ?prop) }
    UNION { ?item schema:description ?val. FILTER(LANG(?val) = "en") BIND("description" AS ?prop) }
    UNION { ?item wikibase:sitelinks ?val. BIND("sitelinks" AS ?prop) } }
  OPTIONAL { ?val rdfs:label ?valLabel. FILTER(LANG(?valLabel) = "en") }
  OPTIONAL { ?val rdfs:label ?valMul. FILTER(LANG(?valMul) = "mul") }
}`;
  const rows = await sparql(http, endpoint, query);
  const acc = new Map<string, Map<string, string[]>>();
  for (const r of rows) {
    const id = qid(r.item?.value);
    const prop = r.prop?.value;
    const raw = r.val?.value;
    if (!id || !prop || raw === undefined) continue;
    const isEntity = raw.startsWith("http://www.wikidata.org/entity/");
    const value = prop === "type" ? qid(raw) : isEntity ? (r.valLabel?.value ?? r.valMul?.value) : raw;
    if (!value) continue;
    if (!acc.has(id)) acc.set(id, new Map());
    const m = acc.get(id)!;
    if (!m.has(prop)) m.set(prop, []);
    if (!m.get(prop)!.includes(value)) m.get(prop)!.push(value);
  }
  const out: SourceTitle[] = [];
  for (const id of qids) {
    const m = acc.get(id);
    if (!m) continue;
    const t = wikidataRecord(id, m);
    if (t) out.push(t);
  }
  return out;
}

function num(v: string | undefined): number | undefined {
  if (v === undefined) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

/** One item's property map → SourceTitle. Exported for tests. */
export function wikidataRecord(id: string, m: Map<string, string[]>): SourceTitle | null {
  const get = (p: string) => m.get(p) ?? [];
  const kinds = get("type").map((t) => WIKIDATA_TYPES[t]).filter(Boolean);
  if (!kinds.length) return null;
  const kind = kinds.includes("series") ? "series" : "movie";
  const title = get("label")[0] ?? get("labelMul")[0];
  if (!title) return null;
  // Publication date (P577), else start time (P580, common on series). Earliest wins: later ones are regional or
  // streaming re-releases (a 2002 film "published" on Netflix in 2024 is still a 2002 film).
  const dated = get("date").length ? get("date") : get("start");
  const dates = dated.filter((d) => /^\d{4}-/.test(d)).sort();
  const releaseDate = dates[0]?.slice(0, 10);
  const duration = get("duration").map(num).find((d) => d !== undefined && d > 0 && d < 1000);
  const netflix = get("netflix");
  const original = get("originalTitle")[0];
  return {
    source: "wikidata",
    sourceRef: id,
    kind,
    title,
    ...(original && original !== title ? { originalTitle: original } : {}),
    ...(get("description")[0] ? { description: get("description")[0] } : {}),
    ...(releaseDate ? { releaseDate, year: Number(releaseDate.slice(0, 4)) } : {}),
    genreLabels: get("genre"),
    cast: get("cast").slice(0, 15),
    directors: get("director"),
    creators: get("creator"),
    countries: get("country"),
    languages: get("language"),
    ...(duration !== undefined ? { runtimeMinutes: Math.round(duration) } : {}),
    ...(num(get("seasons")[0]) !== undefined ? { seasons: num(get("seasons")[0]) } : {}),
    ...(num(get("episodes")[0]) !== undefined ? { episodes: num(get("episodes")[0]) } : {}),
    ...(get("mpaa")[0] ? { contentRating: get("mpaa")[0]!.replace(/^MPA rating /i, "") } : {}),
    notability: num(get("sitelinks")[0]) ?? 0,
    ids: {
      wikidata: id,
      ...(get("imdb")[0] ? { imdb: get("imdb")[0] } : {}),
      ...(get("tmdbMovie")[0] ? { tmdbMovie: get("tmdbMovie")[0] } : {}),
      ...(get("tmdbTv")[0] ? { tmdbTv: get("tmdbTv")[0] } : {}),
      ...(get("tvmaze")[0] ? { tvmaze: get("tvmaze")[0] } : {}),
      ...(netflix.length ? { netflix } : {}),
    },
    availability: netflix.length
      ? [
          {
            provider: "netflix",
            region: "any",
            type: "listing",
            launchUrl: `https://www.netflix.com/title/${encodeURIComponent(netflix[0]!)}`,
            launchKind: "direct",
            basis: "wikidata-netflix-id",
            providerTitleId: netflix[0]!,
          },
        ]
      : [],
  };
}

/** Wikidata's own entity search, limited to films and series. */
export async function wikidataSearch(http: HttpPort, endpoint: string, text: string, limit = 12): Promise<SourceTitle[]> {
  const escaped = text.replace(/\\/g, "\\\\").replace(/"/g, '\\"').slice(0, 120);
  const rows = await sparql(
    http,
    endpoint,
    `SELECT DISTINCT ?item WHERE {
  SERVICE wikibase:mwapi { bd:serviceParam wikibase:endpoint "www.wikidata.org"; wikibase:api "EntitySearch"; mwapi:search "${escaped}"; mwapi:language "en"; mwapi:limit "40". ?item wikibase:apiOutputItem mwapi:item. }
  VALUES ?type { ${TYPE_VALUES} } ?item wdt:P31 ?type.
} LIMIT ${Math.min(40, limit * 2)}`,
  );
  const qids = [...new Set(rows.map((r) => qid(r.item?.value)).filter(Boolean))].slice(0, limit);
  return wikidataDetails(http, endpoint, qids);
}

// ── TVmaze ─────────────────────────────────────────────────────────────────────────────────────────────────────

interface TvmazeShow {
  id: number;
  name: string;
  type?: string;
  language?: string | null;
  genres?: string[];
  status?: string;
  averageRuntime?: number | null;
  runtime?: number | null;
  premiered?: string | null;
  rating?: { average: number | null };
  weight?: number;
  network?: { name: string; country?: { name: string } | null } | null;
  webChannel?: { id: number; name: string } | null;
  image?: { medium?: string; original?: string } | null;
  summary?: string | null;
  externals?: { imdb?: string | null; thetvdb?: number | null };
  _embedded?: {
    seasons?: Array<{ number: number; episodeOrder: number | null }>;
    cast?: Array<{ person: { name: string } }>;
    crew?: Array<{ type: string; person: { name: string } }>;
  };
}

export interface TvmazeEpisode {
  season: number;
  number: number;
  name: string;
  airdate?: string;
  runtime?: number;
}

export function stripHtml(html: string | null | undefined): string | undefined {
  if (!html) return undefined;
  const text = html.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, " ").trim();
  return text || undefined;
}

export function tvmazeRecord(show: TvmazeShow): SourceTitle {
  const seasons = (show._embedded?.seasons ?? []).filter((s) => s.number > 0);
  const episodes = seasons.reduce((n, s) => n + (s.episodeOrder ?? 0), 0);
  const creators = (show._embedded?.crew ?? []).filter((c) => c.type === "Creator").map((c) => c.person.name);
  return {
    source: "tvmaze",
    sourceRef: String(show.id),
    kind: "series",
    title: show.name,
    ...(stripHtml(show.summary) ? { description: stripHtml(show.summary) } : {}),
    ...(show.premiered ? { releaseDate: show.premiered, year: Number(show.premiered.slice(0, 4)) } : {}),
    genreLabels: show.genres ?? [],
    cast: (show._embedded?.cast ?? []).map((c) => c.person.name).filter((n, i, a) => a.indexOf(n) === i).slice(0, 15),
    directors: [],
    creators,
    countries: show.network?.country?.name ? [show.network.country.name] : [],
    languages: show.language ? [show.language] : [],
    ...((show.averageRuntime ?? show.runtime) ? { runtimeMinutes: (show.averageRuntime ?? show.runtime)! } : {}),
    ...(seasons.length ? { seasons: seasons.length } : {}),
    ...(episodes ? { episodes } : {}),
    ...(show.image?.medium || show.image?.original ? { posterUrl: show.image.medium ?? show.image.original! } : {}),
    ...(show.rating?.average ? { rating: { value: show.rating.average, scale: 10, source: "TVmaze community rating" } } : {}),
    ...(show.status ? { status: show.status } : {}),
    ids: { tvmaze: String(show.id), ...(show.externals?.imdb ? { imdb: show.externals.imdb } : {}) },
    // TVmaze's webChannel names the original platform, not where it streams now: not used as availability.
    availability: [],
  };
}

export async function tvmazeShow(http: HttpPort, base: string, id: string): Promise<SourceTitle | null> {
  const show = (await getJson(http, "tvmaze", `${base}/shows/${encodeURIComponent(id)}?embed[]=seasons&embed[]=cast&embed[]=crew`)) as TvmazeShow | null;
  return show ? tvmazeRecord(show) : null;
}

export async function tvmazeEpisodes(http: HttpPort, base: string, id: string): Promise<TvmazeEpisode[]> {
  const list = (await getJson(http, "tvmaze", `${base}/shows/${encodeURIComponent(id)}/episodes`)) as Array<{
    season: number;
    number: number | null;
    name: string;
    airdate?: string;
    runtime?: number | null;
  }> | null;
  return (list ?? [])
    .filter((e) => e.number !== null && e.season > 0)
    .map((e) => ({ season: e.season, number: e.number!, name: e.name, ...(e.airdate ? { airdate: e.airdate } : {}), ...(e.runtime ? { runtime: e.runtime } : {}) }));
}

export async function tvmazeSearch(http: HttpPort, base: string, text: string): Promise<SourceTitle[]> {
  const hits = (await getJson(http, "tvmaze", `${base}/search/shows?q=${encodeURIComponent(text.slice(0, 120))}`)) as Array<{ show: TvmazeShow }> | null;
  return (hits ?? []).slice(0, 10).map((h) => tvmazeRecord(h.show));
}

// ── TMDB (responses arrive through the app.integration in feltkit/catalog.ts) ────────────────────────────────────

const TMDB_IMG = "https://image.tmdb.org/t/p/";

interface TmdbProviders {
  results?: Record<string, { link?: string } & Partial<Record<"flatrate" | "ads" | "free" | "rent" | "buy", Array<{ provider_id: number }>>>>;
}

export function tmdbAvailability(providers: TmdbProviders | undefined, regions: readonly string[]): SourceAvailability[] {
  const out: SourceAvailability[] = [];
  const types = { flatrate: "subscription", ads: "ads", free: "free", rent: "rent", buy: "buy" } as const;
  for (const region of regions) {
    const r = providers?.results?.[region];
    if (!r) continue;
    for (const [key, type] of Object.entries(types) as Array<[keyof typeof types, SourceAvailability["type"]]>) {
      for (const p of r[key] ?? []) {
        const def = providerForTmdb(p.provider_id);
        if (!def) continue;
        if (out.some((a) => a.provider === def.id && a.region === region && a.type === type)) continue;
        // TMDB's link is its own watch page (JustWatch-powered), which links on to the provider: an aggregator hop.
        out.push({ provider: def.id, region, type, ...(r.link ? { launchUrl: r.link, launchKind: "aggregator" as const } : {}), basis: "tmdb-justwatch" });
      }
    }
  }
  return out;
}

/** /movie/{id}?append_to_response=credits,watch/providers,release_dates,external_ids */
export function tmdbMovieRecord(m: Record<string, any>, regions: readonly string[]): SourceTitle {
  const us = (m.release_dates?.results ?? []).find((r: any) => r.iso_3166_1 === "US");
  const cert = (us?.release_dates ?? []).map((d: any) => d.certification).find((c: string) => c);
  return {
    source: "tmdb",
    sourceRef: `movie/${m.id}`,
    kind: "movie",
    title: m.title,
    ...(m.original_title && m.original_title !== m.title ? { originalTitle: m.original_title } : {}),
    ...(m.overview ? { description: m.overview } : {}),
    ...(m.release_date ? { releaseDate: m.release_date, year: Number(m.release_date.slice(0, 4)) } : {}),
    genreLabels: (m.genres ?? []).map((g: any) => g.name),
    cast: (m.credits?.cast ?? []).slice(0, 15).map((c: any) => c.name),
    directors: (m.credits?.crew ?? []).filter((c: any) => c.job === "Director").map((c: any) => c.name),
    creators: [],
    countries: (m.production_countries ?? []).map((c: any) => c.name),
    languages: m.original_language ? [m.original_language] : [],
    ...(m.runtime ? { runtimeMinutes: m.runtime } : {}),
    ...(cert ? { contentRating: cert } : {}),
    ...(m.poster_path ? { posterUrl: `${TMDB_IMG}w342${m.poster_path}` } : {}),
    ...(m.backdrop_path ? { backdropUrl: `${TMDB_IMG}w780${m.backdrop_path}` } : {}),
    ...(m.vote_count >= 20 ? { rating: { value: m.vote_average, scale: 10, source: "TMDB user score", votes: m.vote_count } } : {}),
    ids: { tmdbMovie: String(m.id), ...(m.imdb_id || m.external_ids?.imdb_id ? { imdb: m.imdb_id ?? m.external_ids.imdb_id } : {}) },
    availability: tmdbAvailability(m["watch/providers"], regions),
  };
}

/** /tv/{id}?append_to_response=credits,watch/providers,content_ratings,external_ids */
export function tmdbTvRecord(t: Record<string, any>, regions: readonly string[]): SourceTitle {
  const cert = (t.content_ratings?.results ?? []).find((r: any) => r.iso_3166_1 === "US")?.rating;
  return {
    source: "tmdb",
    sourceRef: `tv/${t.id}`,
    kind: "series",
    title: t.name,
    ...(t.original_name && t.original_name !== t.name ? { originalTitle: t.original_name } : {}),
    ...(t.overview ? { description: t.overview } : {}),
    ...(t.first_air_date ? { releaseDate: t.first_air_date, year: Number(t.first_air_date.slice(0, 4)) } : {}),
    genreLabels: (t.genres ?? []).map((g: any) => g.name),
    cast: (t.credits?.cast ?? []).slice(0, 15).map((c: any) => c.name),
    directors: [],
    creators: (t.created_by ?? []).map((c: any) => c.name),
    countries: t.origin_country ?? [],
    languages: t.original_language ? [t.original_language] : [],
    ...(t.episode_run_time?.[0] ? { runtimeMinutes: t.episode_run_time[0] } : {}),
    ...(t.number_of_seasons ? { seasons: t.number_of_seasons } : {}),
    ...(t.number_of_episodes ? { episodes: t.number_of_episodes } : {}),
    ...(cert ? { contentRating: cert } : {}),
    ...(t.poster_path ? { posterUrl: `${TMDB_IMG}w342${t.poster_path}` } : {}),
    ...(t.backdrop_path ? { backdropUrl: `${TMDB_IMG}w780${t.backdrop_path}` } : {}),
    ...(t.vote_count >= 20 ? { rating: { value: t.vote_average, scale: 10, source: "TMDB user score", votes: t.vote_count } } : {}),
    ...(t.status ? { status: t.status } : {}),
    ids: {
      tmdbTv: String(t.id),
      ...(t.external_ids?.imdb_id ? { imdb: t.external_ids.imdb_id } : {}),
      ...(t.external_ids?.wikidata_id ? { wikidata: t.external_ids.wikidata_id } : {}),
    },
    availability: tmdbAvailability(t["watch/providers"], regions),
  };
}

/** TMDB search results carry genre ids; map them onto canonical genres (used for search hits not yet detailed). */
export function tmdbGenreIds(ids: readonly number[]): string[] {
  return [...new Set(ids.flatMap((id) => TMDB_GENRES[id] ?? []))];
}

// ── Merge ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** Which source wins a field when several supply it. Earlier wins. */
const PRECEDENCE: Record<string, SourceId[]> = {
  title: ["tmdb", "wikidata", "tvmaze"],
  description: ["tmdb", "tvmaze", "wikidata"],
  posterUrl: ["tmdb", "tvmaze"],
  backdropUrl: ["tmdb"],
  cast: ["tmdb", "tvmaze", "wikidata"],
  rating: ["tmdb", "tvmaze"],
  runtimeMinutes: ["tmdb", "wikidata", "tvmaze"],
  seasons: ["tmdb", "tvmaze", "wikidata"],
  episodes: ["tmdb", "tvmaze", "wikidata"],
  contentRating: ["tmdb", "wikidata"],
  releaseDate: ["wikidata", "tmdb", "tvmaze"],
  default: ["tmdb", "wikidata", "tvmaze"],
};

export interface MergedTitle {
  kind: "movie" | "series";
  title: string;
  originalTitle?: string;
  description?: string;
  year?: number;
  releaseDate?: string;
  genres: string[];
  subgenres: string[];
  moods: string[];
  cast: string[];
  directors: string[];
  creators: string[];
  countries: string[];
  languages: string[];
  runtimeMinutes?: number;
  seasons?: number;
  episodes?: number;
  contentRating?: string;
  posterUrl?: string;
  backdropUrl?: string;
  ratingValue?: number;
  ratingScale?: number;
  ratingSource?: string;
  status?: string;
  notability: number;
  /** field → source that supplied it. */
  provenance: Record<string, SourceId>;
}

/** Merge several sources' records for ONE content identity. Deterministic: field precedence, never averaging. */
export function mergeRecords(records: readonly SourceTitle[]): MergedTitle {
  const pick = <K extends keyof SourceTitle>(field: K, prov: Record<string, SourceId>, key = field as string): SourceTitle[K] | undefined => {
    const order = PRECEDENCE[key] ?? PRECEDENCE.default!;
    for (const src of order) {
      const r = records.find((x) => x.source === src);
      const v = r?.[field];
      if (v !== undefined && !(Array.isArray(v) && v.length === 0) && v !== "") {
        prov[key] = src;
        return v;
      }
    }
    return undefined;
  };
  const prov: Record<string, SourceId> = {};
  // TMDB separates movies and TV by endpoint, so its kind is authoritative; otherwise any source saying series wins.
  const kind = records.find((r) => r.source === "tmdb")?.kind ?? (records.some((r) => r.kind === "series") ? "series" : "movie");
  const genreLabels = [...new Set(records.flatMap((r) => r.genreLabels))];
  const genres = canonicalGenres(genreLabels);
  const rating = pick("rating", prov);
  const releaseDate = pick("releaseDate", prov);
  const out: MergedTitle = {
    kind,
    title: pick("title", prov)!,
    genres,
    subgenres: [...new Set(genreLabels.map(subgenreLabel).filter(Boolean))].slice(0, 8),
    moods: inferMoods(genres),
    cast: pick("cast", prov) ?? [],
    directors: pick("directors", prov) ?? [],
    creators: pick("creators", prov) ?? [],
    countries: pick("countries", prov) ?? [],
    languages: pick("languages", prov) ?? [],
    notability: Math.max(0, ...records.map((r) => r.notability ?? 0)),
    provenance: prov,
  };
  const optional = ["originalTitle", "description", "runtimeMinutes", "seasons", "episodes", "contentRating", "posterUrl", "backdropUrl", "status"] as const;
  for (const f of optional) {
    const v = pick(f, prov);
    if (v !== undefined) (out as unknown as Record<string, unknown>)[f] = v;
  }
  if (releaseDate) {
    out.releaseDate = releaseDate;
    out.year = Number(releaseDate.slice(0, 4));
  }
  if (rating) {
    out.ratingValue = rating.value;
    out.ratingScale = rating.scale;
    out.ratingSource = rating.source;
  }
  if (genreLabels.length) prov.genres = records.find((r) => r.genreLabels.length)!.source;
  return out;
}
