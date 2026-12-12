/**
 * Catalog ingest: source records → one content identity each. Runs inside an internal mutation, so a whole batch
 * commits atomically and no client can write the catalog.
 *
 * Identity: every external identifier (Wikidata, IMDb, TMDB, TVmaze, Netflix) maps to at most one title (unique
 * (scheme, value)). A record whose identifiers already belong to a title updates that title; otherwise a new title is
 * created. If a record's identifiers point at two different titles, the first is kept, the conflicting identifier is
 * not reassigned, and the conflict is logged — personal data is never moved automatically.
 */
import type { MutationCtx } from "@feltdb/feltkit";
import { availability, identifiers, sourceRecords, titles } from "./app.js";
import { mergeRecords, type SourceTitle } from "./_sources.js";
import { normalizeTitle, searchWords } from "../shared/text.js";

type Scheme = "wikidata" | "imdb" | "tmdbMovie" | "tmdbTv" | "tvmaze" | "netflix";

export function identifierPairs(r: SourceTitle): Array<[Scheme, string]> {
  const out: Array<[Scheme, string]> = [];
  for (const k of ["wikidata", "imdb", "tmdbMovie", "tmdbTv", "tvmaze"] as const) {
    const v = r.ids[k];
    if (v) out.push([k, v]);
  }
  for (const n of r.ids.netflix ?? []) out.push(["netflix", n]);
  return out;
}

/**
 * Ingest records that describe ONE piece of content (e.g. its Wikidata record and its TVmaze record).
 * Returns the title id.
 */
export async function ingestIdentity(ctx: MutationCtx, records: readonly SourceTitle[], now: number): Promise<string> {
  const db = ctx.db;
  const pairs = records.flatMap(identifierPairs);
  const existing = new Map<string, string>(); // "scheme:value" → titleId
  for (const [scheme, value] of pairs) {
    const [hit] = await db.find(identifiers, { scheme, value }, { limit: 1 });
    if (hit) existing.set(`${scheme}:${value}`, hit.titleId);
  }
  const owners = [...new Set(existing.values())];
  if (owners.length > 1) ctx.log.warn(`catalog: identifiers of "${records[0]?.title}" belong to ${owners.length} titles (${owners.join(", ")}); keeping ${owners[0]}`);

  // Re-merge from every source record this title has, with the new ones replacing their own source's.
  let titleId: string | undefined = owners[0];
  const prior = titleId ? await db.find(sourceRecords, { titleId }) : [];
  const incomingKeys = new Set(records.map((r) => `${r.source}:${r.sourceRef}`));
  const all: SourceTitle[] = [...prior.filter((p) => !incomingKeys.has(`${p.source}:${p.sourceRef}`)).map((p) => JSON.parse(p.payload) as SourceTitle), ...records];
  const m = mergeRecords(all);

  const avail = all.flatMap((r) => r.availability);
  const fields = {
    kind: m.kind,
    title: m.title,
    normTitle: normalizeTitle(m.title),
    ...(m.originalTitle ? { originalTitle: m.originalTitle, normOriginal: normalizeTitle(m.originalTitle) } : {}),
    ...(m.description ? { description: m.description } : {}),
    ...(m.year !== undefined ? { year: m.year } : {}),
    ...(m.releaseDate ? { releaseDate: m.releaseDate } : {}),
    genres: m.genres,
    subgenres: m.subgenres,
    moods: m.moods,
    cast: m.cast,
    directors: m.directors,
    creators: m.creators,
    countries: m.countries,
    languages: m.languages,
    ...(m.runtimeMinutes !== undefined ? { runtimeMinutes: m.runtimeMinutes } : {}),
    ...(m.seasons !== undefined ? { seasons: m.seasons } : {}),
    ...(m.episodes !== undefined ? { episodes: m.episodes } : {}),
    ...(m.contentRating ? { contentRating: m.contentRating } : {}),
    ...(m.posterUrl ? { posterUrl: m.posterUrl } : {}),
    ...(m.backdropUrl ? { backdropUrl: m.backdropUrl } : {}),
    ...(m.ratingValue !== undefined ? { ratingValue: m.ratingValue, ratingScale: m.ratingScale, ratingSource: m.ratingSource } : {}),
    ...(m.status ? { status: m.status } : {}),
    notability: m.notability,
    providers: [...new Set(avail.map((a) => a.provider))].sort(),
    netflixListed: all.some((r) => (r.ids.netflix?.length ?? 0) > 0),
    searchText: searchWords(m.title, m.originalTitle, m.cast, m.directors, m.creators, m.genres, m.subgenres, m.year !== undefined ? String(m.year) : undefined),
    provenance: m.provenance,
    sources: [...new Set(all.map((r) => r.source))].sort(),
    updatedAt: now,
  };

  if (titleId) {
    const current = await db.get(titles, titleId);
    if (current) await db.replace(titles, titleId, fields);
    else titleId = undefined;
  }
  if (!titleId) titleId = await db.insert(titles, fields);

  for (const [scheme, value] of pairs) {
    if (!existing.has(`${scheme}:${value}`)) {
      await db.insert(identifiers, { scheme, value, titleId });
      existing.set(`${scheme}:${value}`, titleId);
    }
  }

  for (const r of records) {
    const [rec] = await db.find(sourceRecords, { source: r.source, sourceRef: r.sourceRef }, { limit: 1 });
    const row = { titleId, source: r.source, sourceRef: r.sourceRef, payload: JSON.stringify(r), retrievedAt: now };
    if (rec) await db.replace(sourceRecords, rec.id, row);
    else await db.insert(sourceRecords, row);
  }

  // Availability: each source's statements replace that source's earlier ones, stamped with this verification time.
  const bases = new Set(records.flatMap((r) => (r.source === "wikidata" ? ["wikidata-netflix-id"] : r.source === "tmdb" ? ["tmdb-justwatch"] : [])));
  const current = await db.find(availability, { titleId });
  for (const a of current) if (bases.has(a.basis)) await db.delete(availability, a.id);
  const seen = new Set<string>();
  for (const a of records.flatMap((r) => r.availability)) {
    const k = `${a.provider}|${a.region}|${a.type}|${a.basis}`;
    if (seen.has(k)) continue;
    seen.add(k);
    await db.insert(availability, {
      titleId,
      provider: a.provider,
      region: a.region,
      type: a.type,
      basis: a.basis,
      verifiedAt: now,
      ...(a.launchUrl ? { launchUrl: a.launchUrl } : {}),
      ...(a.launchKind ? { launchKind: a.launchKind } : {}),
      ...(a.providerTitleId ? { providerTitleId: a.providerTitleId } : {}),
    });
  }
  // The denormalized provider list reflects what remains after replacement.
  const after = await db.find(availability, { titleId });
  const providers = [...new Set(after.map((a) => a.provider))].sort();
  if (providers.join() !== fields.providers.join()) await db.patch(titles, titleId, { providers });
  return titleId;
}

/** Group source records that share any identifier, so each group is one content identity. */
export function groupByIdentity(records: readonly SourceTitle[]): SourceTitle[][] {
  const groups: SourceTitle[][] = [];
  const keyToGroup = new Map<string, number>();
  for (const r of records) {
    const keys = identifierPairs(r).map(([s, v]) => `${s}:${v}`);
    const hit = keys.map((k) => keyToGroup.get(k)).find((g) => g !== undefined);
    const g = hit ?? groups.push([]) - 1;
    groups[g]!.push(r);
    for (const k of keys) keyToGroup.set(k, g);
  }
  return groups;
}
