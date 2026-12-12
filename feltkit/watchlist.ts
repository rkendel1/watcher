/** The watchlist: saved titles, one identity each, whichever providers carry them. The caller's own only. */
import { fail, s } from "@feltdb/feltkit";
import { app, availability, titles, watchlist } from "./app.js";
import { me, personalFor, toCard, titlesByIds } from "./_cards.js";
import { PRIORITIES } from "../shared/domain.js";

export const add = app.mutation({
  access: "watchlist.write",
  args: { titleId: s.string(), priority: s.optional(s.enum(PRIORITIES)), notes: s.optional(s.string({ maxLength: 2000 })) },
  returns: s.object({ added: s.boolean() }),
  capability: { name: "watchlist.add", description: "Save a title to the caller's watchlist (idempotent)." },
  handler: async (ctx, { titleId, priority = "normal", notes }) => {
    const userId = me(ctx);
    const t = await ctx.db.get(titles, titleId);
    if (!t) fail("NOT_FOUND", "That title is not in the catalog.");
    const [cur] = await ctx.db.find(watchlist, { userId, titleId }, { limit: 1 });
    if (cur) return { added: false };
    await ctx.db.insert(watchlist, { userId, titleId, priority, addedAt: Date.now(), providersSnapshot: t.providers, ...(notes?.trim() ? { notes: notes.trim() } : {}) });
    return { added: true };
  },
});

export const update = app.mutation({
  access: "watchlist.write",
  args: { titleId: s.string(), priority: s.optional(s.enum(PRIORITIES)), notes: s.optional(s.string({ maxLength: 2000 })), acknowledge: s.optional(s.boolean()) },
  handler: async (ctx, { titleId, priority, notes, acknowledge }) => {
    const userId = me(ctx);
    const [cur] = await ctx.db.find(watchlist, { userId, titleId }, { limit: 1 });
    if (!cur) fail("NOT_FOUND", "That title is not on your watchlist.");
    const t = acknowledge ? await ctx.db.get(titles, titleId) : null;
    await ctx.db.patch(watchlist, cur.id, {
      ...(priority ? { priority } : {}),
      ...(notes !== undefined ? { notes: notes.trim() || undefined } : {}),
      ...(t ? { providersSnapshot: t.providers } : {}),
    });
  },
});

export const remove = app.mutation({
  access: "watchlist.write",
  args: { titleId: s.string() },
  handler: async (ctx, { titleId }) => {
    const userId = me(ctx);
    for (const r of await ctx.db.find(watchlist, { userId, titleId })) await ctx.db.delete(watchlist, r.id);
  },
});

const RANK = { high: 0, normal: 1, low: 2 } as const;

/** The watchlist with availability and what changed since each title was saved. */
export const list = app.query({
  access: "watchlist.read",
  args: { kind: s.optional(s.enum(["movie", "series"] as const)), genre: s.optional(s.string()), provider: s.optional(s.string()), sort: s.optional(s.enum(["priority", "added"] as const)) },
  handler: async (ctx, { kind, genre, provider, sort = "priority" }) => {
    const userId = me(ctx);
    const rows = await ctx.db.find(watchlist, { userId });
    const ts = await titlesByIds(ctx.db, rows.map((r) => r.titleId));
    const personal = await personalFor(ctx.db, userId, rows.map((r) => r.titleId));
    const items = [];
    for (const r of rows) {
      const t = ts.get(r.titleId);
      if (!t) continue;
      if (kind && t.kind !== kind) continue;
      if (genre && !t.genres.includes(genre)) continue;
      if (provider && !t.providers.includes(provider)) continue;
      const avail = await ctx.db.find(availability, { titleId: t.id });
      const verifiedAt = avail.length ? Math.max(...avail.map((a) => a.verifiedAt)) : null;
      items.push({
        card: toCard(t, personal),
        priority: r.priority,
        notes: r.notes ?? null,
        addedAt: r.addedAt,
        availabilityVerifiedAt: verifiedAt,
        newlyAvailable: t.providers.filter((p: string) => !r.providersSnapshot.includes(p)),
        noLongerListed: r.providersSnapshot.filter((p) => !t.providers.includes(p)),
      });
    }
    items.sort((a, b) => (sort === "priority" ? RANK[a.priority] - RANK[b.priority] : 0) || b.addedAt - a.addedAt);
    return items;
  },
});
