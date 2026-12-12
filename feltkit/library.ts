/**
 * The personal viewing library: viewing state, progress, ratings, notes. Always the caller's own records — every
 * read and write is keyed by the session's principal id; no function takes a user id.
 */
import { fail, s } from "@feltdb/feltkit";
import { app, library, progress, titles, viewingEvents } from "./app.js";
import { me, personalFor, toCard, titlesByIds } from "./_cards.js";
import { transition, VIEWING_STATES, type ViewingState } from "../shared/domain.js";
import { hash } from "../shared/text.js";

async function entry(ctx: any, userId: string, titleId: string) {
  const [row] = await ctx.db.find(library, { userId, titleId }, { limit: 1 });
  return row ?? null;
}

async function requireTitle(ctx: any, titleId: string) {
  const t = await ctx.db.get(titles, titleId);
  if (!t) fail("NOT_FOUND", "That title is not in the catalog.");
  return t;
}

/** Set the viewing state. Dates follow deterministically (shared/domain.ts transition). */
export const setState = app.mutation({
  access: "library.write",
  args: { titleId: s.string(), state: s.enum(VIEWING_STATES) },
  returns: s.object({ state: s.string(), startedAt: s.optional(s.number()), completedAt: s.optional(s.number()), rewatch: s.boolean() }),
  capability: { name: "library.setstate", description: "Set the caller's viewing state for a title: not_started, in_progress, paused, completed, abandoned or not_interested." },
  handler: async (ctx, { titleId, state }) => {
    const userId = me(ctx);
    await requireTitle(ctx, titleId);
    const now = Date.now();
    const cur = await entry(ctx, userId, titleId);
    const next = transition(cur, state as ViewingState, now);
    const fields = { state: next.state, basis: "manual" as const, rewatch: next.rewatch ?? false, lastActivityAt: now, updatedAt: now };
    if (cur) {
      const { startedAt: _s, completedAt: _c, ...rest } = cur;
      void _s;
      void _c;
      await ctx.db.replace(library, cur.id, { ...rest, ...fields, ...(next.startedAt !== undefined ? { startedAt: next.startedAt } : {}), ...(next.completedAt !== undefined ? { completedAt: next.completedAt } : {}) });
    } else {
      await ctx.db.insert(library, { userId, titleId, source: "manual", addedAt: now, ...fields, ...(next.startedAt !== undefined ? { startedAt: next.startedAt } : {}), ...(next.completedAt !== undefined ? { completedAt: next.completedAt } : {}) });
    }
    if (state === "completed") {
      const day = new Date(now).toISOString().slice(0, 10);
      const dedupeKey = hash(`manual-complete|${titleId}|${now}`);
      await ctx.db.insert(viewingEvents, { userId, titleId, watchedOn: day, source: "manual", dedupeKey, createdAt: now });
    }
    return { state: next.state, rewatch: next.rewatch ?? false, ...(next.startedAt !== undefined ? { startedAt: next.startedAt } : {}), ...(next.completedAt !== undefined ? { completedAt: next.completedAt } : {}) };
  },
});

/** Personal rating, like/dislike, notes, rewatch flag. `clear` removes fields. */
export const update = app.mutation({
  access: "library.write",
  args: {
    titleId: s.string(),
    rating: s.optional(s.number({ minimum: 1, maximum: 10 })),
    liked: s.optional(s.enum(["like", "dislike"] as const)),
    notes: s.optional(s.string({ maxLength: 4000 })),
    rewatch: s.optional(s.boolean()),
    clear: s.optional(s.array(s.enum(["rating", "liked", "notes"] as const))),
  },
  handler: async (ctx, { titleId, clear = [], ...changes }) => {
    const userId = me(ctx);
    await requireTitle(ctx, titleId);
    const now = Date.now();
    const cur = await entry(ctx, userId, titleId);
    const base = cur ?? { userId, titleId, state: "not_started", basis: "manual", source: "manual", rewatch: false, addedAt: now, lastActivityAt: now };
    const next: Record<string, unknown> = { ...base, updatedAt: now };
    delete next.id;
    delete next.__version;
    for (const [k, v] of Object.entries(changes)) if (v !== undefined) next[k] = k === "notes" ? String(v).trim() : v;
    for (const k of clear) delete next[k];
    if (cur) await ctx.db.replace(library, cur.id, next as any);
    else await ctx.db.insert(library, next as any);
  },
});

/** Where the person is. Starting progress on an unstarted title marks it in progress. */
export const setProgress = app.mutation({
  access: "library.write",
  args: {
    titleId: s.string(),
    season: s.optional(s.number({ minimum: 0 })),
    episode: s.optional(s.number({ minimum: 0 })),
    episodeTitle: s.optional(s.string({ maxLength: 300 })),
    percent: s.optional(s.number({ minimum: 0, maximum: 100 })),
  },
  returns: s.object({ state: s.string() }),
  capability: { name: "library.setprogress", description: "Record the caller's position in a title: season and episode for a series, percent for a movie." },
  handler: async (ctx, { titleId, ...pos }) => {
    const userId = me(ctx);
    const t = await requireTitle(ctx, titleId);
    if (t.kind === "movie" && (pos.season !== undefined || pos.episode !== undefined)) fail("INVALID_ARGUMENT", "A movie has no seasons or episodes; record a percent instead.");
    const now = Date.now();
    const [cur] = await ctx.db.find(progress, { userId, titleId }, { limit: 1 });
    const row = {
      userId,
      titleId,
      source: "manual" as const,
      basis: "manual" as const,
      updatedAt: now,
      ...Object.fromEntries(Object.entries(pos).filter(([, v]) => v !== undefined)),
    };
    if (cur) await ctx.db.replace(progress, cur.id, row);
    else await ctx.db.insert(progress, row);
    const lib = await entry(ctx, userId, titleId);
    let state: ViewingState = lib?.state ?? "not_started";
    if (state === "not_started" || state === "completed" || state === "abandoned" || state === "not_interested") {
      const next = transition(lib, "in_progress", now);
      state = "in_progress";
      const fields = { state, basis: "manual" as const, rewatch: next.rewatch ?? false, lastActivityAt: now, updatedAt: now, ...(next.startedAt !== undefined ? { startedAt: next.startedAt } : {}) };
      if (lib) {
        const { completedAt: _c, ...rest } = lib;
        void _c;
        await ctx.db.replace(library, lib.id, { ...rest, ...fields });
      } else await ctx.db.insert(library, { userId, titleId, source: "manual", addedAt: now, ...fields });
    } else if (lib) await ctx.db.patch(library, lib.id, { lastActivityAt: now, updatedAt: now, ...(lib.basis !== "manual" ? { basis: "manual" as const } : {}) });
    return { state };
  },
});

/** Forget a title entirely: library entry, progress and its viewing history. A correction, not a state. */
export const remove = app.mutation({
  access: "library.write",
  args: { titleId: s.string(), includeHistory: s.optional(s.boolean()) },
  handler: async (ctx, { titleId, includeHistory }) => {
    const userId = me(ctx);
    for (const r of await ctx.db.find(library, { userId, titleId })) await ctx.db.delete(library, r.id);
    for (const r of await ctx.db.find(progress, { userId, titleId })) await ctx.db.delete(progress, r.id);
    if (includeHistory) for (const r of await ctx.db.find(viewingEvents, { userId, titleId })) await ctx.db.delete(viewingEvents, r.id);
  },
});

/** The library as cards, most recent activity first, optionally by state. */
export const list = app.query({
  access: "library.read",
  args: { states: s.optional(s.array(s.enum(VIEWING_STATES))), basis: s.optional(s.string()) },
  handler: async (ctx, { states, basis }) => {
    const userId = me(ctx);
    const rows = (await ctx.db.find(library, { userId })).filter((r) => (!states?.length || states.includes(r.state)) && (!basis || r.basis === basis));
    rows.sort((a, b) => b.lastActivityAt - a.lastActivityAt);
    const ts = await titlesByIds(ctx.db, rows.map((r) => r.titleId));
    const personal = await personalFor(ctx.db, userId, rows.map((r) => r.titleId));
    const counts: Record<string, number> = {};
    for (const r of await ctx.db.find(library, { userId })) counts[r.state] = (counts[r.state] ?? 0) + 1;
    return {
      counts,
      items: rows.filter((r) => ts.has(r.titleId)).map((r) => ({
        card: toCard(ts.get(r.titleId)!, personal),
        entry: { state: r.state, basis: r.basis, source: r.source, rating: r.rating ?? null, liked: r.liked ?? null, notes: r.notes ?? null, rewatch: r.rewatch, addedAt: r.addedAt, startedAt: r.startedAt ?? null, completedAt: r.completedAt ?? null, lastActivityAt: r.lastActivityAt },
      })),
    };
  },
});
