/**
 * Catalog sync from Wikidata's Netflix-listed titles, as a durable, resumable run:
 *   start  → one listing query (~31k titles, a few seconds) stored as a queue in FeltDB, most notable first;
 *   step   → the next batch: Wikidata details, TVmaze for series, TMDB when configured → ingest → mark done.
 * A step that fails leaves its entries undone; the next step retries them. Nothing is lost if the process stops.
 */
import { fail, s } from "@feltdb/feltkit";
import { app, syncQueue, syncRuns } from "./app.js";
import { api } from "./_generated/api.js";
import { me } from "./_cards.js";
import { groupByIdentity } from "./_ingest.js";
import { SOURCES, httpPort } from "./_http.js";
import { enrich } from "./_enrich.js";
import { wikidataDetails, wikidataNetflixListings, type NetflixListing } from "./_sources.js";

export const createRun = app.mutation({
  access: "catalog.sync",
  visibility: "internal",
  args: { total: s.number() },
  handler: async (ctx, { total }) => {
    const now = Date.now();
    for (const r of await ctx.db.find(syncRuns, { status: "running" })) await ctx.db.patch(syncRuns, r.id, { status: "failed", lastError: "Superseded by a new run.", updatedAt: now });
    return ctx.db.insert(syncRuns, { source: "wikidata-netflix", status: "running", total, processed: 0, failed: 0, startedAt: now, updatedAt: now, startedBy: me(ctx) });
  },
});

export const enqueue = app.mutation({
  access: "catalog.sync",
  visibility: "internal",
  args: { runId: s.string(), start: s.number(), items: s.string() },
  handler: async (ctx, { runId, start, items }) => {
    const list = JSON.parse(items) as NetflixListing[];
    for (let i = 0; i < list.length; i++) await ctx.db.insert(syncQueue, { runId, order: start + i, qid: list[i]!.qid, kind: list[i]!.kind, done: false });
  },
});

export const nextBatch = app.query({
  access: "catalog.sync",
  visibility: "internal",
  args: { runId: s.string(), size: s.number() },
  handler: async (ctx, { runId, size }) => {
    const page = await ctx.db.query(syncQueue, { where: [{ field: "runId", eq: runId }, { field: "done", eq: false }], orderBy: [{ field: "order", direction: "asc" }], limit: size });
    return page.records.map((r) => ({ id: r.id, qid: r.qid }));
  },
});

export const markDone = app.mutation({
  access: "catalog.sync",
  visibility: "internal",
  args: { runId: s.string(), ids: s.array(s.string()), missing: s.array(s.string()), error: s.optional(s.string()) },
  handler: async (ctx, { runId, ids, missing, error }) => {
    const run = await ctx.db.get(syncRuns, runId);
    if (!run) fail("NOT_FOUND", "No such sync run.");
    const now = Date.now();
    for (const id of ids) await ctx.db.patch(syncQueue, id, { done: true, ...(missing.includes(id) ? { error: "not returned by Wikidata" } : {}) });
    const processed = run.processed + ids.length;
    const remaining = await ctx.db.query(syncQueue, { where: [{ field: "runId", eq: runId }, { field: "done", eq: false }], limit: 1 });
    await ctx.db.patch(syncRuns, runId, {
      processed,
      failed: run.failed + missing.length,
      updatedAt: now,
      ...(error ? { lastError: error } : {}),
      ...(remaining.records.length ? {} : { status: "done" as const, finishedAt: now }),
    });
    return { processed, total: run.total, done: !remaining.records.length };
  },
});

export const recordError = app.mutation({
  access: "catalog.sync",
  visibility: "internal",
  args: { runId: s.string(), error: s.string() },
  handler: async (ctx, { runId, error }) => {
    await ctx.db.patch(syncRuns, runId, { lastError: error.slice(0, 300), updatedAt: Date.now() });
  },
});

/** Start a sync: list every Netflix-listed title on Wikidata and queue it (optionally only the `limit` best known). */
export const start = app.action({
  access: "catalog.sync",
  args: { limit: s.optional(s.number({ minimum: 1 })) },
  handler: async (ctx, { limit }) => {
    const all = await wikidataNetflixListings(httpPort(ctx), SOURCES.sparql);
    const list = limit ? all.slice(0, limit) : all;
    const runId: string = await ctx.runMutation(api.sync.createRun, { total: list.length });
    for (let i = 0; i < list.length; i += 1000) {
      await ctx.runMutation(api.sync.enqueue, { runId, start: i, items: JSON.stringify(list.slice(i, i + 1000)) });
      ctx.emit({ type: "queued", count: Math.min(i + 1000, list.length), total: list.length });
    }
    return { runId, total: list.length, available: all.length };
  },
});

/** Process the next batch of a run. Call repeatedly until `done`. */
export const step = app.action({
  access: "catalog.sync",
  args: { runId: s.string(), size: s.optional(s.number({ minimum: 1, maximum: 100 })) },
  handler: async (ctx, { runId, size = 40 }) => {
    const batch: Array<{ id: string; qid: string }> = await ctx.runQuery(api.sync.nextBatch, { runId, size });
    if (!batch.length) return { processed: 0, done: true, total: 0, ingested: 0 };
    try {
      const details = await wikidataDetails(httpPort(ctx), SOURCES.sparql, batch.map((b) => b.qid));
      const records = await enrich(ctx, details, { tmdb: true });
      const groups = groupByIdentity(records);
      const ids: string[] = groups.length ? await ctx.runMutation(api.catalog.ingest, { payload: JSON.stringify(groups) }) : [];
      const got = new Set(details.map((d) => d.sourceRef));
      const r: { processed: number; total: number; done: boolean } = await ctx.runMutation(api.sync.markDone, {
        runId,
        ids: batch.map((b) => b.id),
        missing: batch.filter((b) => !got.has(b.qid)).map((b) => b.id),
      });
      return { ...r, ingested: ids.length };
    } catch (e) {
      await ctx.runMutation(api.sync.recordError, { runId, error: (e as Error).message });
      throw e;
    }
  },
});

export const runs = app.query({
  access: "catalog.sync",
  handler: async (ctx) => (await ctx.db.find(syncRuns, {})).sort((a, b) => b.startedAt - a.startedAt).slice(0, 10),
});
