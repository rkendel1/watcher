/**
 * Enrichment helpers shared by catalog actions and the sync: TVmaze for series, TMDB through its integration.
 */
import type { ActionCtx } from "@feltdb/feltkit";
import { api } from "./_generated/api.js";
import { SOURCES, httpPort } from "./_http.js";
import { tmdbMovieRecord, tmdbTvRecord, tvmazeShow, type SourceTitle } from "./_sources.js";

/** Availability is requested for this region. */
export const REGION = "US";

/** TMDB through its integration. Returns null when no key is configured (or TMDB refuses it), and records why. */
export async function tmdbCall(ctx: ActionCtx, op: "search" | "movie" | "tv" | "configuration", input: Record<string, unknown>): Promise<any | null> {
  try {
    return await ctx.integrations.invoke(`tmdb.${op}`, input);
  } catch (e) {
    const err = e as { code?: string; message?: string };
    const msg = String(err.message ?? e);
    const notConfigured = /credential|not set|no value|api key|401|Invalid API key/i.test(msg);
    await ctx.runMutation(api.catalog.recordSourceStatus, { source: "tmdb", state: notConfigured ? "not_configured" : "error", detail: notConfigured ? "No TMDB key is set (credential-ref:tmdb). TMDB posters, ratings and per-region availability are off." : msg });
    if (notConfigured) return null;
    ctx.log.warn(`tmdb.${op}: ${msg}`);
    return null;
  }
}

/** TMDB details for a title's TMDB id, as a SourceTitle, or null. */
export async function tmdbDetails(ctx: ActionCtx, r: { ids: SourceTitle["ids"]; kind: "movie" | "series" }): Promise<SourceTitle | null> {
  if (r.ids.tmdbMovie && r.kind === "movie") {
    const m = await tmdbCall(ctx, "movie", { id: r.ids.tmdbMovie, append_to_response: "credits,watch/providers,release_dates,external_ids" });
    return m ? tmdbMovieRecord(m, [REGION]) : null;
  }
  if (r.ids.tmdbTv) {
    const t = await tmdbCall(ctx, "tv", { id: r.ids.tmdbTv, append_to_response: "credits,watch/providers,content_ratings,external_ids" });
    return t ? tmdbTvRecord(t, [REGION]) : null;
  }
  return null;
}

/** Add TVmaze (series) and TMDB (when configured) records to Wikidata ones, sequentially (polite to rate limits). */
export async function enrich(ctx: ActionCtx, base: SourceTitle[], options: { tmdb: boolean }): Promise<SourceTitle[]> {
  const http = httpPort(ctx);
  const out: SourceTitle[] = [...base];
  let tmdbOn = options.tmdb;
  for (const r of base) {
    if (r.kind === "series" && r.ids.tvmaze) {
      try {
        const show = await tvmazeShow(http, SOURCES.tvmaze, r.ids.tvmaze);
        if (show) out.push(show);
      } catch (e) {
        ctx.log.warn(`tvmaze ${r.ids.tvmaze}: ${(e as Error).message}`);
      }
    }
    if (tmdbOn && (r.ids.tmdbMovie || r.ids.tmdbTv)) {
      const t = await tmdbDetails(ctx, r);
      if (t) out.push(t);
      else tmdbOn = false; // not configured or refused: do not ask again for the rest of this batch
    }
  }
  return out;
}

