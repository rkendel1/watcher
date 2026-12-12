/** The caller's preferences: what recommendations lean towards. */
import { s } from "@feltdb/feltkit";
import { app, preferences } from "./app.js";
import { me } from "./_cards.js";

const DEFAULTS = { genres: [] as string[], dislikedGenres: [] as string[], moods: [] as string[], providers: ["netflix"], region: "US", includeRewatch: false, includeAbandoned: false };

export const get = app.query({
  access: "prefs.read",
  handler: async (ctx) => {
    const userId = me(ctx);
    const [p] = await ctx.db.find(preferences, { userId }, { limit: 1 });
    return p ? { ...DEFAULTS, ...p, saved: true } : { ...DEFAULTS, saved: false };
  },
});

export const set = app.mutation({
  access: "prefs.write",
  args: {
    genres: s.optional(s.array(s.string())),
    dislikedGenres: s.optional(s.array(s.string())),
    moods: s.optional(s.array(s.string())),
    providers: s.optional(s.array(s.string())),
    runtimeMax: s.optional(s.number({ minimum: 0, maximum: 600 })),
    includeRewatch: s.optional(s.boolean()),
    includeAbandoned: s.optional(s.boolean()),
  },
  handler: async (ctx, changes) => {
    const userId = me(ctx);
    const [p] = await ctx.db.find(preferences, { userId }, { limit: 1 });
    const merged = { ...DEFAULTS, ...(p ?? {}), ...Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined)), userId, updatedAt: Date.now() } as Record<string, unknown>;
    delete merged.id;
    delete merged.__version;
    if (changes.runtimeMax === 0) delete merged.runtimeMax;
    if (p) await ctx.db.replace(preferences, p.id, merged as any);
    else await ctx.db.insert(preferences, merged as any);
  },
});
