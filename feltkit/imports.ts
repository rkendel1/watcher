/**
 * Netflix viewing-history import: upload → match → review → commit, with corrections afterwards.
 *
 * What an import may conclude (and the basis it records):
 *  - series: the person started it (in_progress, basis "imported"); position = the latest episode watched. Never
 *    "completed" — a history file cannot show that the last episode was finished.
 *  - movie with a Netflix bookmark (ViewingActivity.csv) and a known runtime: position = bookmark / runtime
 *    (basis "inferred"); ≥ 90% is treated as completed (basis "inferred").
 *  - movie without a bookmark: watched at least partly, completion unknown (basis "unconfirmed") until the person
 *    confirms it — Home asks.
 *  - a title the person already set by hand keeps their state; the import only adds viewing events.
 * Every viewing row is kept as a viewing event with its original title text and date. Re-importing a file adds
 * nothing twice: each row has a stable dedupe key, unique per user.
 */
import { fail, s, type MutationCtx } from "@feltdb/feltkit";
import { app, episodes, importGroups, imports, library, progress, titles, viewingEvents } from "./app.js";
import { api } from "./_generated/api.js";
import { me, titlesByIds, toCard } from "./_cards.js";
import { groupByIdentity } from "./_ingest.js";
import { SOURCES, httpPort } from "./_http.js";
import { enrich } from "./_enrich.js";
import { wikidataSearch, tvmazeSearch, type SourceTitle } from "./_sources.js";
import { groupHistory, parseNetflixHistory, type HistoryGroup } from "../shared/netflix-csv.js";
import { matchGroup, type MatchCandidate } from "../shared/match.js";
import { normalizeTitle } from "../shared/text.js";

type Row = HistoryGroup["rows"][number];

async function candidatesFor(ctx: { db: MutationCtx["db"] }, names: readonly string[]): Promise<MatchCandidate[]> {
  const out = new Map<string, MatchCandidate>();
  for (const name of names) {
    const n = normalizeTitle(name);
    if (!n) continue;
    const hits = [...(await ctx.db.find(titles, { normTitle: n }, { limit: 25 })), ...(await ctx.db.find(titles, { normOriginal: n }, { limit: 25 }))];
    for (const t of hits) {
      out.set(t.id, {
        id: t.id,
        title: t.title,
        kind: t.kind,
        ...(t.year !== undefined ? { year: t.year } : {}),
        netflixListed: t.netflixListed,
        normTitles: [t.normTitle, ...(t.normOriginal ? [t.normOriginal] : [])],
      });
    }
  }
  return [...out.values()];
}

async function applyMatch(ctx: MutationCtx, group: Record<string, any>) {
  const outcome = matchGroup({ candidates: group.candidates, episodic: group.episodic, firstWatched: group.firstWatched }, await candidatesFor(ctx, group.candidates));
  return {
    status: outcome.status,
    matchCandidates: JSON.stringify(outcome.candidates),
    basis: outcome.basis,
    ...(outcome.titleId ? { titleId: outcome.titleId } : {}),
    ...(outcome.suggested ? { suggested: outcome.suggested } : {}),
  };
}

/** Parse an export, group it by title and match each group against the catalog. Nothing is applied yet. */
export const create = app.mutation({
  access: "imports.write",
  args: { fileName: s.string({ maxLength: 200 }), text: s.string({ minLength: 1, maxLength: 12_000_000 }), profile: s.optional(s.string()) },
  handler: async (ctx, { fileName, text, profile }) => {
    const userId = me(ctx);
    let parsed;
    try {
      parsed = parseNetflixHistory(text);
    } catch (e) {
      fail("INVALID_ARGUMENT", (e as Error).message);
    }
    if (parsed.profiles.length > 1 && !profile) {
      fail("FAILED_PRECONDITION", `This file has several Netflix profiles (${parsed.profiles.join(", ")}). Choose one to import.`, { profiles: parsed.profiles } as any);
    }
    const rows = profile ? parsed.rows.filter((r) => r.profile === profile) : parsed.rows;
    if (!rows.length) fail("INVALID_ARGUMENT", "The file has no viewing rows to import.");
    const now = Date.now();
    const importId = await ctx.db.insert(imports, {
      userId,
      fileName,
      format: parsed.format,
      rows: rows.length,
      skipped: parsed.skipped.length,
      status: "review",
      createdAt: now,
      ...(profile ? { profile } : {}),
      ...(parsed.dateOrder ? { dateOrder: parsed.dateOrder.order, dateOrderProven: parsed.dateOrder.proven } : {}),
    });
    const counts = { matched: 0, ambiguous: 0, unmatched: 0 };
    for (const g of groupHistory(rows)) {
      const base = {
        userId,
        importId,
        key: g.key,
        name: g.name,
        candidates: g.candidates,
        episodic: g.episodic,
        rows: JSON.stringify(g.rows),
        rowCount: g.rows.length,
        firstWatched: g.rows[0]!.date,
        lastWatched: g.rows[g.rows.length - 1]!.date,
      };
      const m = await applyMatch(ctx, base);
      counts[m.status]++;
      await ctx.db.insert(importGroups, { ...base, ...m });
    }
    return { importId, rows: rows.length, skipped: parsed.skipped.slice(0, 50), ...counts, dateOrder: parsed.dateOrder ?? null, format: parsed.format };
  },
});

/** The caller's imports, newest first. */
export const list = app.query({
  access: "imports.read",
  handler: async (ctx) => {
    const userId = me(ctx);
    const rows = await ctx.db.find(imports, { userId });
    return rows.sort((a, b) => b.createdAt - a.createdAt);
  },
});

/** One import with its groups and candidate cards, for review. */
export const get = app.query({
  access: "imports.read",
  args: { importId: s.string() },
  owner: { collection: imports, id: "importId", field: "userId" },
  handler: async (ctx, { importId }) => {
    const imp = await ctx.db.get(imports, importId);
    const groups = await ctx.db.find(importGroups, { importId });
    const ids = groups.flatMap((g) => [...JSON.parse(g.matchCandidates).map((c: { id: string }) => c.id), ...(g.titleId ? [g.titleId] : [])]);
    const ts = await titlesByIds(ctx.db, ids);
    const empty = { library: new Map(), progress: new Map(), watchlist: new Map() };
    const order = { ambiguous: 0, unmatched: 1, matched: 2, confirmed: 3, skipped: 4 } as const;
    return {
      import: imp,
      groups: groups
        .sort((a, b) => order[a.status] - order[b.status] || (a.lastWatched < b.lastWatched ? 1 : -1))
        .map((g) => ({
          id: g.id,
          name: g.name,
          names: g.candidates,
          episodic: g.episodic,
          rowCount: g.rowCount,
          firstWatched: g.firstWatched,
          lastWatched: g.lastWatched,
          status: g.status,
          basis: g.basis,
          titleId: g.titleId ?? null,
          suggested: g.suggested ?? null,
          committedTitleId: g.committedTitleId ?? null,
          sample: (JSON.parse(g.rows) as Row[]).slice(-3).map((r) => r.rawTitle),
          candidates: (JSON.parse(g.matchCandidates) as Array<{ id: string; reasons: string[]; excluded?: string }>)
            .filter((c) => ts.has(c.id))
            .map((c) => ({ ...c, card: toCard(ts.get(c.id)!, empty), description: ts.get(c.id)!.description ?? null, countries: ts.get(c.id)!.countries })),
        })),
    };
  },
});

/**
 * Choose the title a group means (or skip it). After commit this is a correction: the group's viewing events move to
 * the chosen title, and an imported-only library entry on the wrong title is removed.
 */
export const choose = app.mutation({
  access: "imports.write",
  args: { groupId: s.string(), titleId: s.optional(s.string()), skip: s.optional(s.boolean()) },
  owner: { collection: importGroups, id: "groupId", field: "userId" },
  handler: async (ctx, { groupId, titleId, skip }) => {
    const userId = me(ctx);
    const g = (await ctx.db.get(importGroups, groupId))!;
    if (!skip && !titleId) fail("INVALID_ARGUMENT", "Choose a title or skip the group.");
    if (titleId && !(await ctx.db.get(titles, titleId))) fail("NOT_FOUND", "That title is not in the catalog.");
    await ctx.db.patch(importGroups, groupId, skip ? { status: "skipped", titleId: undefined } : { status: "confirmed", titleId: titleId! });
    if (!g.committedTitleId) return { moved: 0 };
    // Already committed: correct the history.
    const from = g.committedTitleId;
    const events = await ctx.db.find(viewingEvents, { groupId });
    let moved = 0;
    for (const e of events) {
      if (skip) await ctx.db.delete(viewingEvents, e.id);
      else {
        await ctx.db.patch(viewingEvents, e.id, { titleId: titleId! });
        moved++;
      }
    }
    await dropImportedOnly(ctx, userId, from);
    if (!skip) {
      await applyToLibrary(ctx, userId, titleId!, JSON.parse(g.rows) as Row[], g.episodic, Date.now());
      await ctx.db.patch(importGroups, groupId, { committedTitleId: titleId! });
    } else await ctx.db.patch(importGroups, groupId, { committedTitleId: undefined });
    return { moved };
  },
});

/** Remove a library entry that only an import created, when no viewing events remain for it. */
async function dropImportedOnly(ctx: MutationCtx, userId: string, titleId: string) {
  const remaining = await ctx.db.find(viewingEvents, { userId, titleId }, { limit: 1 });
  if (remaining.length) return;
  for (const l of await ctx.db.find(library, { userId, titleId })) if (l.basis !== "manual") await ctx.db.delete(library, l.id);
  for (const p of await ctx.db.find(progress, { userId, titleId })) if (p.basis !== "manual") await ctx.db.delete(progress, p.id);
}

const ms = (day: string) => Date.parse(`${day}T12:00:00Z`);

/** Library and progress from imported rows, without overriding anything the person set by hand. */
async function applyToLibrary(ctx: MutationCtx, userId: string, titleId: string, rows: Row[], episodic: boolean, now: number) {
  const t = (await ctx.db.get(titles, titleId))!;
  const sorted = [...rows].sort((a, b) => (a.date < b.date ? -1 : 1));
  const first = sorted[0]!;
  const last = sorted[sorted.length - 1]!;
  const [lib] = await ctx.db.find(library, { userId, titleId }, { limit: 1 });
  const [prog] = await ctx.db.find(progress, { userId, titleId }, { limit: 1 });

  // What the evidence supports.
  let state: "in_progress" | "completed" = "in_progress";
  let basis: "imported" | "inferred" | "unconfirmed" = "imported";
  let pos: Record<string, unknown> = {};
  if (episodic || t.kind === "series") {
    let episode: number | undefined;
    if (last.season !== undefined && last.episodeTitle) {
      const eps = await ctx.db.find(episodes, { titleId, season: last.season });
      episode = eps.find((e) => normalizeTitle(e.name) === normalizeTitle(last.episodeTitle!))?.number;
    }
    pos = { ...(last.season !== undefined ? { season: last.season } : {}), ...(episode !== undefined ? { episode } : {}), ...(last.episodeTitle ? { episodeTitle: last.episodeTitle } : {}) };
  } else {
    const withBookmark = [...sorted].reverse().find((r) => r.bookmarkSeconds !== undefined);
    if (withBookmark && t.runtimeMinutes) {
      const percent = Math.min(100, Math.round((withBookmark.bookmarkSeconds! / (t.runtimeMinutes * 60)) * 100));
      basis = "inferred";
      pos = { percent };
      if (percent >= 90) state = "completed";
    } else basis = "unconfirmed";
  }

  if (lib && lib.basis === "manual") {
    await ctx.db.patch(library, lib.id, { lastActivityAt: Math.max(lib.lastActivityAt, ms(last.date)), updatedAt: now });
    return;
  }
  const fields = {
    state,
    basis,
    source: "netflix-import" as const,
    rewatch: lib?.rewatch ?? false,
    startedAt: Math.min(lib?.startedAt ?? Infinity, ms(first.date)),
    ...(state === "completed" ? { completedAt: ms(last.date) } : {}),
    lastActivityAt: Math.max(lib?.lastActivityAt ?? 0, ms(last.date)),
    updatedAt: now,
  };
  if (lib) {
    const { completedAt: _c, ...rest } = lib;
    void _c;
    await ctx.db.replace(library, lib.id, { ...rest, ...fields });
  } else await ctx.db.insert(library, { userId, titleId, addedAt: now, ...fields });

  if (Object.keys(pos).length && (!prog || prog.basis !== "manual")) {
    const row = { userId, titleId, source: "netflix-import" as const, basis: basis === "unconfirmed" ? ("imported" as const) : basis, updatedAt: now, ...pos };
    if (prog) await ctx.db.replace(progress, prog.id, row);
    else await ctx.db.insert(progress, row);
  }
}

/** Apply every matched or confirmed group: viewing events (deduplicated), then library and progress. */
export const commit = app.mutation({
  access: "imports.write",
  args: { importId: s.string() },
  owner: { collection: imports, id: "importId", field: "userId" },
  handler: async (ctx, { importId }) => {
    const userId = me(ctx);
    const imp = (await ctx.db.get(imports, importId))!;
    if (imp.status === "committed") fail("FAILED_PRECONDITION", "This import was already applied. Correct individual titles instead.");
    const groups = await ctx.db.find(importGroups, { importId });
    const now = Date.now();
    let events = 0;
    let duplicates = 0;
    let titlesApplied = 0;
    let pending = 0;
    for (const g of groups) {
      if (g.status === "ambiguous" || g.status === "unmatched") {
        pending++;
        continue;
      }
      if (g.status === "skipped" || !g.titleId) continue;
      const rows = JSON.parse(g.rows) as Row[];
      for (const r of rows) {
        const dedupeKey = `netflix:${r.rowKey}`;
        if ((await ctx.db.find(viewingEvents, { userId, dedupeKey }, { limit: 1 })).length) {
          duplicates++;
          continue;
        }
        await ctx.db.insert(viewingEvents, {
          userId,
          titleId: g.titleId,
          watchedOn: r.date,
          rawTitle: r.rawTitle,
          rawDate: r.rawDate,
          source: "netflix-import",
          importId,
          groupId: g.id,
          dedupeKey,
          createdAt: now,
          ...(r.season !== undefined ? { season: r.season } : {}),
          ...(r.seasonLabel ? { seasonLabel: r.seasonLabel } : {}),
          ...(r.episodeTitle ? { episodeTitle: r.episodeTitle } : {}),
          ...(r.durationSeconds !== undefined ? { durationSeconds: r.durationSeconds } : {}),
          ...(r.bookmarkSeconds !== undefined ? { bookmarkSeconds: r.bookmarkSeconds } : {}),
          ...(r.profile ? { profile: r.profile } : {}),
        });
        events++;
      }
      await applyToLibrary(ctx, userId, g.titleId, rows, g.episodic, now);
      await ctx.db.patch(importGroups, g.id, { committedTitleId: g.titleId });
      titlesApplied++;
    }
    await ctx.db.patch(imports, importId, { status: "committed", committedAt: now });
    return { events, duplicates, titles: titlesApplied, pendingReview: pending };
  },
});

/** Internal: re-run matching for groups still unmatched or ambiguous (after new titles were looked up). */
export const rematch = app.mutation({
  access: "imports.write",
  visibility: "internal",
  args: { importId: s.string() },
  handler: async (ctx, { importId }) => {
    const userId = me(ctx);
    const imp = await ctx.db.get(imports, importId);
    if (!imp || imp.userId !== userId) fail("NOT_FOUND", "No such import.");
    let changed = 0;
    for (const g of await ctx.db.find(importGroups, { importId })) {
      if (g.status !== "unmatched" && g.status !== "ambiguous") continue;
      const m = await applyMatch(ctx, g);
      if (m.status !== g.status || m.matchCandidates !== g.matchCandidates) {
        await ctx.db.patch(importGroups, g.id, { ...m, titleId: m.titleId, suggested: m.suggested });
        changed++;
      }
    }
    return changed;
  },
});

/** Look up unmatched titles at the catalog sources, add what is found, and match again. */
export const resolve = app.action({
  access: "imports.write",
  args: { importId: s.string(), max: s.optional(s.number({ minimum: 1, maximum: 40 })) },
  handler: async (ctx, { importId, max = 25 }) => {
    const detail: { groups: Array<{ status: string; name: string; names: string[]; episodic: boolean }> } = await ctx.runQuery(api.imports.get, { importId });
    const pending = detail.groups.filter((g) => g.status === "unmatched").slice(0, max);
    const http = httpPort(ctx);
    let found = 0;
    const failures: string[] = [];
    for (const g of pending) {
      try {
        // The most specific name first ("Glass Onion: A Knives Out Mystery"), then shorter ones ("Glass Onion").
        let wd: SourceTitle[] = [];
        for (const name of g.names) {
          wd = await wikidataSearch(http, SOURCES.sparql, name, 6);
          if (wd.length) break;
        }
        let records: SourceTitle[] = [...wd];
        if (g.episodic && !wd.some((w) => w.kind === "series")) records.push(...(await tvmazeSearch(http, SOURCES.tvmaze, g.name)).slice(0, 3));
        records = await enrich(ctx, records, { tmdb: false });
        if (records.length) {
          await ctx.runMutation(api.catalog.ingest, { payload: JSON.stringify(groupByIdentity(records)) });
          found++;
        }
      } catch (e) {
        failures.push(`${g.name}: ${(e as Error).message}`);
      }
    }
    const changed: number = await ctx.runMutation(api.imports.rematch, { importId });
    return { searched: pending.length, found, changed, failures: failures.slice(0, 10) };
  },
});
