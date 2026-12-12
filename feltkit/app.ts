/**
 * Watchwell: a personal streaming-discovery and viewing-management layer.
 *
 * One FeltDB instance per environment holds two kinds of data with different owners:
 *  - the catalog (titles, identifiers, availability, episodes, source records): shared, written only by catalog
 *    ingest (internal functions fed by source adapters), never by a client;
 *  - personal data (library, progress, viewing history, watchlist, preferences, imports): every record carries the
 *    owner's principal id, and every function derives it from the session — no function accepts a user id.
 *
 * The same functions serve the web app (src/), the Fire TV app (native/) and AppPort clients.
 */
import { feltkit, s } from "@feltdb/feltkit";
import { INFO_SOURCES, KINDS, PRIORITIES, STATE_BASES, VIEWING_STATES } from "../shared/domain.js";

export const app = feltkit({
  name: "watchwell",
  description: "Find something worth watching across streaming services, and keep your own viewing library.",
  roles: {
    // Everyone signed in: browse the catalog, keep their own library. Personal functions only ever touch the
    // caller's own records (see feltkit/_personal.ts).
    member: ["catalog.read", "catalog.lookup", "library.*", "watchlist.*", "imports.*", "prefs.*"],
    // Operators: run catalog syncs; set the TMDB key and other configuration in Studio.
    admin: ["catalog.sync", "credential.*", "configuration.*", "feltkit.operations.*"],
    // An agent (e.g. a natural-language discovery assistant) may read the catalog through the published
    // capabilities; it cannot touch anyone's library.
    agent: ["catalog.read"],
  },
  auth: { accounts: { roles: ["member"] } },
  dev: {
    users: [
      { id: "ada", name: "Ada Lovelace", roles: ["member", "admin"] },
      { id: "grace", name: "Grace Hopper", roles: ["member"] },
    ],
  },
  services: { configuration: true },
});

const KIND = s.enum(KINDS);

// ── Catalog ────────────────────────────────────────────────────────────────────────────────────────────────────

/** One content identity, whatever providers carry it. Fields are merged from source records (see sourceRecords). */
export const titles = app.collection(
  "titles",
  {
    kind: KIND,
    title: s.string({ minLength: 1 }),
    normTitle: s.string(),
    originalTitle: s.optional(s.string()),
    normOriginal: s.optional(s.string()),
    description: s.optional(s.string()),
    year: s.optional(s.number()),
    releaseDate: s.optional(s.string()),
    genres: s.array(s.string()),
    subgenres: s.array(s.string()),
    /** Inferred from genres by shared/genres.ts MOOD_RULES; never from a source. */
    moods: s.array(s.string()),
    cast: s.array(s.string()),
    directors: s.array(s.string()),
    creators: s.array(s.string()),
    countries: s.array(s.string()),
    languages: s.array(s.string()),
    runtimeMinutes: s.optional(s.number()),
    seasons: s.optional(s.number()),
    episodes: s.optional(s.number()),
    contentRating: s.optional(s.string()),
    posterUrl: s.optional(s.string()),
    backdropUrl: s.optional(s.string()),
    ratingValue: s.optional(s.number()),
    ratingScale: s.optional(s.number()),
    ratingSource: s.optional(s.string()),
    status: s.optional(s.string()),
    /** Wikipedia sitelinks (how widely known), 0 when unknown. */
    notability: s.number(),
    /** Provider ids with any availability record (derived from the availability collection, for filtering). */
    providers: s.array(s.string()),
    netflixListed: s.boolean(),
    searchText: s.string(),
    /** field → source that supplied it. */
    provenance: s.record(s.string()),
    sources: s.array(s.string()),
    updatedAt: s.number(),
  },
  {
    indexes: [
      { fields: ["normTitle"] },
      { fields: ["normOriginal"] },
      { fields: ["notability"], directions: ["desc"] },
      { fields: ["kind", "notability"], directions: ["asc", "desc"] },
      { fields: ["kind", "year"], directions: ["asc", "desc"] },
      { fields: ["year"], directions: ["desc"] },
    ],
    search: ["searchText"],
  },
);

/** External identifiers → content identity. Unique per (scheme, value): one identity per external id. */
export const identifiers = app.collection(
  "identifiers",
  {
    scheme: s.enum(["wikidata", "imdb", "tmdbMovie", "tmdbTv", "tvmaze", "netflix"] as const),
    value: s.string(),
    titleId: s.ref(titles),
  },
  { unique: [["scheme", "value"]], indexes: [{ fields: ["titleId"] }] },
);

/** Each source's normalized record for a title, kept so fields can be re-merged and traced to their origin. */
export const sourceRecords = app.collection(
  "sourceRecords",
  {
    titleId: s.ref(titles),
    source: s.enum(["wikidata", "tvmaze", "tmdb"] as const),
    sourceRef: s.string(),
    /** JSON of the adapter's SourceTitle. */
    payload: s.string(),
    retrievedAt: s.number(),
  },
  { unique: [["source", "sourceRef"]], indexes: [{ fields: ["titleId"] }] },
);

/** Where a title can be watched, according to one source, as of verifiedAt. Several per title. */
export const availability = app.collection(
  "availability",
  {
    titleId: s.ref(titles),
    provider: s.string(),
    region: s.string(),
    type: s.enum(["subscription", "ads", "free", "rent", "buy", "listing"] as const),
    launchUrl: s.optional(s.string()),
    launchKind: s.optional(s.enum(["direct", "provider-search", "aggregator"] as const)),
    basis: s.enum(["wikidata-netflix-id", "tmdb-justwatch"] as const),
    providerTitleId: s.optional(s.string()),
    verifiedAt: s.number(),
  },
  { unique: [["titleId", "provider", "region", "type", "basis"]], indexes: [{ fields: ["titleId"] }] },
);

export const episodes = app.collection(
  "episodes",
  {
    titleId: s.ref(titles),
    season: s.number(),
    number: s.number(),
    name: s.string(),
    airdate: s.optional(s.string()),
    runtime: s.optional(s.number()),
    source: s.string(),
  },
  { unique: [["titleId", "season", "number"]], indexes: [{ fields: ["titleId"] }] },
);

/** A catalog sync run and its durable work queue (resumable: each step takes the next undone entries). */
export const syncRuns = app.collection("syncRuns", {
  source: s.string(),
  status: s.enum(["queued", "running", "done", "failed"] as const),
  total: s.number(),
  processed: s.number(),
  failed: s.number(),
  startedAt: s.number(),
  updatedAt: s.number(),
  finishedAt: s.optional(s.number()),
  lastError: s.optional(s.string()),
  startedBy: s.string(),
});

export const syncQueue = app.collection(
  "syncQueue",
  {
    runId: s.ref(syncRuns),
    order: s.number(),
    qid: s.string(),
    kind: KIND,
    done: s.boolean(),
    error: s.optional(s.string()),
  },
  { indexes: [{ fields: ["runId", "done", "order"] }] },
);

/** What the app last learned about each source (e.g. "TMDB: not configured"). */
export const sourceStatus = app.collection(
  "sourceStatus",
  {
    source: s.string(),
    state: s.enum(["ok", "not_configured", "error"] as const),
    detail: s.string(),
    checkedAt: s.number(),
  },
  { unique: [["source"]] },
);

// ── Personal ───────────────────────────────────────────────────────────────────────────────────────────────────

export const library = app.collection(
  "library",
  {
    userId: s.string(),
    titleId: s.ref(titles),
    state: s.enum(VIEWING_STATES),
    /** How certain the state is (shared/domain.ts STATE_BASES). */
    basis: s.enum(STATE_BASES),
    source: s.enum(INFO_SOURCES),
    rating: s.optional(s.number({ minimum: 1, maximum: 10 })),
    liked: s.optional(s.enum(["like", "dislike"] as const)),
    notes: s.optional(s.string({ maxLength: 4000 })),
    rewatch: s.boolean(),
    addedAt: s.number(),
    startedAt: s.optional(s.number()),
    completedAt: s.optional(s.number()),
    /** Last viewing activity (manual change, progress update or imported viewing). */
    lastActivityAt: s.number(),
    updatedAt: s.number(),
  },
  { unique: [["userId", "titleId"]], indexes: [{ fields: ["userId", "lastActivityAt"], directions: ["asc", "desc"] }, { fields: ["userId", "state"] }] },
);

/** Where the person is in a title. One per (user, title). */
export const progress = app.collection(
  "progress",
  {
    userId: s.string(),
    titleId: s.ref(titles),
    season: s.optional(s.number()),
    episode: s.optional(s.number()),
    episodeTitle: s.optional(s.string()),
    percent: s.optional(s.number({ minimum: 0, maximum: 100 })),
    source: s.enum(INFO_SOURCES),
    basis: s.enum(STATE_BASES),
    updatedAt: s.number(),
  },
  { unique: [["userId", "titleId"]] },
);

/** Individual viewings: imported rows (with their original text and date) or manual completions. Append-only. */
export const viewingEvents = app.collection(
  "viewingEvents",
  {
    userId: s.string(),
    titleId: s.ref(titles),
    watchedOn: s.string(),
    rawTitle: s.optional(s.string()),
    rawDate: s.optional(s.string()),
    season: s.optional(s.number()),
    seasonLabel: s.optional(s.string()),
    episodeTitle: s.optional(s.string()),
    durationSeconds: s.optional(s.number()),
    bookmarkSeconds: s.optional(s.number()),
    profile: s.optional(s.string()),
    source: s.enum(INFO_SOURCES),
    importId: s.optional(s.string()),
    groupId: s.optional(s.string()),
    /** Same viewing, same key: re-importing a file adds nothing twice. */
    dedupeKey: s.string(),
    createdAt: s.number(),
  },
  { unique: [["userId", "dedupeKey"]], indexes: [{ fields: ["userId", "titleId"] }, { fields: ["groupId"] }] },
);

export const watchlist = app.collection(
  "watchlist",
  {
    userId: s.string(),
    titleId: s.ref(titles),
    priority: s.enum(PRIORITIES),
    notes: s.optional(s.string({ maxLength: 2000 })),
    addedAt: s.number(),
    /** The title's providers when it was added (or last acknowledged), to show availability changes since. */
    providersSnapshot: s.array(s.string()),
  },
  { unique: [["userId", "titleId"]], indexes: [{ fields: ["userId", "addedAt"], directions: ["asc", "desc"] }] },
);

export const preferences = app.collection(
  "preferences",
  {
    userId: s.string(),
    genres: s.array(s.string()),
    dislikedGenres: s.array(s.string()),
    moods: s.array(s.string()),
    providers: s.array(s.string()),
    runtimeMax: s.optional(s.number()),
    region: s.string(),
    includeRewatch: s.boolean(),
    includeAbandoned: s.boolean(),
    updatedAt: s.number(),
  },
  { unique: [["userId"]] },
);

export const imports = app.collection(
  "imports",
  {
    userId: s.string(),
    fileName: s.string(),
    format: s.enum(["viewing-history", "viewing-activity"] as const),
    profile: s.optional(s.string()),
    dateOrder: s.optional(s.string()),
    dateOrderProven: s.optional(s.boolean()),
    rows: s.number(),
    skipped: s.number(),
    status: s.enum(["review", "committed"] as const),
    createdAt: s.number(),
    committedAt: s.optional(s.number()),
  },
  { indexes: [{ fields: ["userId", "createdAt"], directions: ["asc", "desc"] }] },
);

/** One imported title (a show's episodes, or a movie) and its match. */
export const importGroups = app.collection(
  "importGroups",
  {
    userId: s.string(),
    importId: s.ref(imports),
    key: s.string(),
    name: s.string(),
    candidates: s.array(s.string()),
    episodic: s.boolean(),
    /** JSON of the group's rows (shared/netflix-csv.ts HistoryGroup rows). */
    rows: s.string(),
    rowCount: s.number(),
    firstWatched: s.string(),
    lastWatched: s.string(),
    status: s.enum(["matched", "ambiguous", "unmatched", "confirmed", "skipped"] as const),
    /** JSON of shared/match.ts RankedCandidate[]. */
    matchCandidates: s.string(),
    basis: s.string(),
    titleId: s.optional(s.string()),
    suggested: s.optional(s.string()),
    committedTitleId: s.optional(s.string()),
  },
  { indexes: [{ fields: ["importId"] }] },
);

// ── TMDB (optional) ────────────────────────────────────────────────────────────────────────────────────────────

/**
 * TMDB, for posters, ratings and per-region availability (JustWatch data). The key never leaves the server: it is
 * `credential-ref:tmdb`, set in Studio → Integrations or `npx feltkit credential set credential-ref:tmdb`, and
 * `FELTKIT_CREDENTIAL_TMDB` in production. Use a TMDB "API Read Access Token" (sent as Bearer).
 * Application code only (expose: false): no client can call TMDB through Watchwell.
 */
const raw = s.unknown();
export const tmdb = app.integration("tmdb", {
  description: "The Movie Database (TMDB) API v3. Metadata, artwork, and JustWatch-powered watch providers.",
  baseUrl: { env: "TMDB_API_URL", default: "https://api.themoviedb.org/3" },
  credential: "credential-ref:tmdb",
  expose: false,
  timeoutMs: 15_000,
  health: { path: "/configuration" },
  operations: {
    configuration: { method: "GET", path: "/configuration", output: raw, effect: "observation", access: "catalog.read" },
    search: { method: "GET", path: "/search/multi", input: { query: s.string(), include_adult: s.string() }, output: raw, effect: "observation", access: "catalog.read" },
    movie: { method: "GET", path: "/movie/{id}", input: { id: s.string(), append_to_response: s.string() }, output: raw, effect: "observation", access: "catalog.read" },
    tv: { method: "GET", path: "/tv/{id}", input: { id: s.string(), append_to_response: s.string() }, output: raw, effect: "observation", access: "catalog.read" },
  },
});
