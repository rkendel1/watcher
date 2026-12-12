/**
 * Matching an imported history title to catalog records. Deterministic; every decision carries its reasons.
 *
 * The server looks candidates up by normalized title (an indexed equality read) and hands them here.
 * Outcomes:
 *  - matched:   exactly one plausible candidate.
 *  - ambiguous: several plausible candidates. A `suggested` one may be preselected (e.g. the only one Netflix
 *               lists), but the person confirms it.
 *  - unmatched: none. The person can search for it or skip it.
 */
import { normalizeTitle } from "./text.js";

export interface MatchCandidate {
  id: string;
  title: string;
  kind: "movie" | "series";
  year?: number;
  netflixListed: boolean;
  normTitles: string[];
}

export interface RankedCandidate {
  id: string;
  reasons: string[];
  excluded?: string;
}

export interface MatchOutcome {
  status: "matched" | "ambiguous" | "unmatched";
  titleId?: string;
  suggested?: string;
  candidates: RankedCandidate[];
  basis: string;
}

export function matchGroup(
  group: { candidates: readonly string[]; episodic: boolean; firstWatched: string },
  catalog: readonly MatchCandidate[],
): MatchOutcome {
  const watchedYear = Number(group.firstWatched.slice(0, 4));
  const wanted = group.candidates.map(normalizeTitle);
  const seen = new Set<string>();
  const ranked: Array<RankedCandidate & { rank: number; c: MatchCandidate; confirmed: boolean }> = [];

  for (const c of catalog) {
    if (seen.has(c.id)) continue;
    const at = wanted.findIndex((w) => c.normTitles.includes(w));
    if (at < 0) continue;
    seen.add(c.id);
    const reasons = [at === 0 ? "exact title" : `exact title of "${group.candidates[at]}"`];
    let excluded: string | undefined;
    if (c.year !== undefined && Number.isFinite(watchedYear) && c.year > watchedYear) {
      excluded = `released ${c.year}, after it was first watched (${watchedYear})`;
    }
    const kindFits = group.episodic ? c.kind === "series" : c.kind === "movie";
    reasons.push(kindFits ? (group.episodic ? "watched as episodes: a series" : "watched as one title: a movie") : "kind differs from how it was watched");
    if (c.netflixListed) reasons.push("listed on Netflix");
    // Matched only after dropping a Netflix qualifier ("The Office (U.S.)" → "The Office"): the qualifier must agree.
    const qualifier = group.candidates.map((n) => n.match(/^(.*?)\s*\(([^()]+)\)$/)).find((m) => m && normalizeTitle(m[1]!) === wanted[at])?.[2];
    let confirmed = true;
    if (qualifier !== undefined) {
      const year = /^\d{4}$/.test(qualifier) ? Number(qualifier) : undefined;
      confirmed = year !== undefined && c.year === year;
      reasons.push(confirmed ? `released ${year}, as Netflix's "(${qualifier})" says` : `Netflix calls it "(${qualifier})"; check this is the right one`);
    }
    ranked.push({ id: c.id, reasons, ...(excluded ? { excluded } : {}), rank: at * 10 + (kindFits ? 0 : 5) + (c.netflixListed ? 0 : 1), c, confirmed });
  }

  ranked.sort((a, b) => a.rank - b.rank);
  const strip = (r: (typeof ranked)[number]): RankedCandidate => ({ id: r.id, reasons: r.reasons, ...(r.excluded ? { excluded: r.excluded } : {}) });
  const plausible = ranked.filter((r) => !r.excluded);
  // A candidate of the right kind beats one of the wrong kind; title position (exact full title first) beats both.
  const best = plausible.filter((r) => (r.c.kind === "series") === group.episodic);
  const pool = best.length ? best : plausible;
  const top = pool.length ? pool.filter((r) => Math.floor(r.rank / 10) === Math.floor(pool[0]!.rank / 10)) : [];

  if (top.length === 1 && !top[0]!.confirmed) {
    return { status: "ambiguous", suggested: top[0]!.id, candidates: ranked.map(strip), basis: top[0]!.reasons.join("; ") };
  }
  if (top.length === 1) {
    return { status: "matched", titleId: top[0]!.id, candidates: ranked.map(strip), basis: top[0]!.reasons.join("; ") };
  }
  if (top.length > 1) {
    const listed = top.filter((r) => r.c.netflixListed);
    return {
      status: "ambiguous",
      ...(listed.length === 1 ? { suggested: listed[0]!.id } : {}),
      candidates: ranked.map(strip),
      basis: `${top.length} catalog titles share this name`,
    };
  }
  return {
    status: "unmatched",
    candidates: ranked.map(strip),
    basis: ranked.length ? "every candidate was excluded" : "no catalog title has this name",
  };
}
