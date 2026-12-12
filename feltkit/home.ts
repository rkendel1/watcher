/**
 * Home: deciding what to watch tonight, and where the person left off. Deterministic: shared/catalog.ts recommend().
 */
import { s } from "@feltdb/feltkit";
import { app, library, preferences, watchlist } from "./app.js";
import { CardSchema, allPersonal, cardFields, me, personalFor, toCard, titlesByIds, topTitles } from "./_cards.js";
import { recommend, type PersonalSignal } from "../shared/catalog.js";

const ACTIVE_DAYS = 21;
const DAY = 86_400_000;

/** Continue watching, pick up where you left off, recently saved, and imported titles awaiting confirmation. */
export const overview = app.query({
  access: "library.read",
  handler: async (ctx) => {
    const userId = me(ctx);
    const now = Date.now();
    const lib = await ctx.db.find(library, { userId });
    const unfinished = lib.filter((r) => (r.state === "in_progress" || r.state === "paused") && r.basis !== "unconfirmed");
    const continueWatching = unfinished.filter((r) => r.state === "in_progress" && now - r.lastActivityAt < ACTIVE_DAYS * DAY).sort((a, b) => b.lastActivityAt - a.lastActivityAt);
    const pickUp = unfinished.filter((r) => !continueWatching.includes(r)).sort((a, b) => b.lastActivityAt - a.lastActivityAt);
    const unconfirmed = lib.filter((r) => r.basis === "unconfirmed").sort((a, b) => b.lastActivityAt - a.lastActivityAt);
    const saved = (await ctx.db.query(watchlist, { where: [{ field: "userId", eq: userId }], orderBy: [{ field: "addedAt", direction: "desc" }], limit: 8 })).records;
    const ids = [...continueWatching, ...pickUp, ...unconfirmed.slice(0, 12)].map((r) => r.titleId).concat(saved.map((w) => w.titleId));
    const ts = await titlesByIds(ctx.db, ids);
    const personal = await personalFor(ctx.db, userId, ids);
    const cards = (rows: Array<{ titleId: string }>) => rows.filter((r) => ts.has(r.titleId)).map((r) => toCard(ts.get(r.titleId)!, personal));
    return {
      continueWatching: cards(continueWatching),
      pickUp: cards(pickUp),
      recentlySaved: cards(saved),
      unconfirmed: cards(unconfirmed.slice(0, 12)),
      unconfirmedCount: unconfirmed.length,
      libraryCount: lib.length,
    };
  },
});

/**
 * A short list of titles to watch tonight, each with the reasons it was picked. Excludes finished, abandoned,
 * dismissed and started titles unless asked. No model involved.
 */
export const tonight = app.query({
  access: "catalog.read",
  args: {
    kind: s.optional(s.enum(["movie", "series"] as const)),
    providers: s.optional(s.array(s.string())),
    genres: s.optional(s.array(s.string())),
    moods: s.optional(s.array(s.string())),
    runtimeMax: s.optional(s.number()),
    count: s.optional(s.number({ minimum: 1, maximum: 24 })),
    includeRewatch: s.optional(s.boolean()),
    includeAbandoned: s.optional(s.boolean()),
    includeStarted: s.optional(s.boolean()),
  },
  returns: s.object({ items: s.array(CardSchema), considered: s.number() }),
  capability: {
    name: "catalog.tonight",
    description: "A small, explained selection of movies or series for the caller to watch now, from their preferences, ratings, history, watchlist and provider availability.",
  },
  handler: async (ctx, args) => {
    const userId = ctx.auth.principal?.id ?? null;
    const personal = userId ? await allPersonal(ctx.db, userId) : { library: new Map(), progress: new Map(), watchlist: new Map() };
    const [p] = userId ? await ctx.db.find(preferences, { userId }, { limit: 1 }) : [];
    const prefs = { genres: p?.genres ?? [], dislikedGenres: p?.dislikedGenres ?? [], moods: p?.moods ?? [], providers: p?.providers ?? ["netflix"], ...(p?.runtimeMax ? { runtimeMax: p.runtimeMax } : {}) };

    // Candidates: the best-known titles (of the requested kind) plus everything on the watchlist.
    const pool = { records: await topTitles(ctx.db, 2500, args.kind) };
    const byId = new Map(pool.records.map((t) => [t.id, t]));
    const extra = await titlesByIds(ctx.db, [...personal.watchlist.keys(), ...personal.library.keys()].filter((id) => !byId.has(id)));
    for (const [id, t] of extra) byId.set(id, t);

    const signals: PersonalSignal[] = [];
    for (const id of new Set([...personal.library.keys(), ...personal.watchlist.keys()])) {
      const lib = personal.library.get(id);
      const t = byId.get(id);
      signals.push({
        titleId: id,
        state: lib?.state ?? "not_started",
        genres: t?.genres ?? [],
        ...(lib?.rating !== undefined ? { rating: lib.rating } : {}),
        ...(lib?.liked ? { liked: lib.liked } : {}),
        ...(personal.watchlist.has(id) ? { onWatchlist: true } : {}),
      });
    }
    const recs = recommend([...byId.values()].map(cardFields), signals, prefs, {
      count: args.count ?? 6,
      year: new Date().getUTCFullYear(),
      ...(args.kind ? { kind: args.kind } : {}),
      ...(args.providers?.length ? { providers: args.providers } : {}),
      ...(args.genres?.length ? { genres: args.genres } : {}),
      ...(args.moods?.length ? { moods: args.moods } : {}),
      ...(args.runtimeMax ? { runtimeMax: args.runtimeMax } : {}),
      includeRewatch: args.includeRewatch ?? p?.includeRewatch ?? false,
      includeAbandoned: args.includeAbandoned ?? p?.includeAbandoned ?? false,
      includeStarted: args.includeStarted ?? false,
    });
    return { items: recs.map((r) => toCard(byId.get(r.id)!, personal, r.reasons)), considered: byId.size };
  },
});
