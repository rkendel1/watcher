/**
 * Catalog adapters against REAL responses recorded from Wikidata and TVmaze (tests/fixtures/sources.json, made by
 * scripts/record-fixtures.ts). TMDB responses cannot be recorded without an API key, so its normalizer is tested
 * against a sample written from TMDB's published response schema — marked as such below.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mergeRecords, tmdbMovieRecord, tvmazeEpisodes, tvmazeShow, wikidataRecord, wikidataSearch, USER_AGENT, type HttpPort } from "../feltkit/_sources.js";
import { matchGroup } from "../shared/match.js";
import { normalizeTitle } from "../shared/text.js";

const fixtures = JSON.parse(readFileSync(new URL("./fixtures/sources.json", import.meta.url), "utf8")) as {
  responses: Array<{ url: string; status: number; body: string }>;
};

/** Replays recorded responses in order per URL; records the headers each request sent. */
function replay(): HttpPort & { headers: Array<Record<string, string>> } {
  const used = new Set<number>();
  const headers: Array<Record<string, string>> = [];
  const http = (async (url: string, init?: { headers?: Record<string, string> }) => {
    headers.push(init?.headers ?? {});
    const i = fixtures.responses.findIndex((r, n) => r.url === url && !used.has(n));
    if (i < 0) throw new Error(`no recorded response for ${url}`);
    used.add(i);
    const r = fixtures.responses[i]!;
    return new Response(r.body, { status: r.status });
  }) as HttpPort & { headers: Array<Record<string, string>> };
  http.headers = headers;
  return http;
}

const SPARQL = "https://query.wikidata.org/sparql";
const TVMAZE = "https://api.tvmaze.com";

test("Wikidata: a Netflix-listed movie carries identity, metadata and a direct Netflix launch URL", async () => {
  const http = replay();
  const [glass] = await wikidataSearch(http, SPARQL, "Glass Onion");
  assert.equal(glass!.title, "Glass Onion: A Knives Out Mystery");
  assert.equal(glass!.kind, "movie");
  assert.equal(glass!.year, 2022);
  assert.equal(glass!.ids.netflix![0], "81458416");
  assert.ok(glass!.ids.imdb && glass!.ids.tmdbMovie, "cross-references give one identity across sources");
  assert.ok(glass!.genreLabels.length && glass!.cast.length && glass!.directors.includes("Rian Johnson"));
  const a = glass!.availability[0]!;
  assert.deepEqual([a.provider, a.type, a.launchKind, a.basis], ["netflix", "listing", "direct", "wikidata-netflix-id"]);
  assert.equal(a.launchUrl, "https://www.netflix.com/title/81458416");
  assert.ok(http.headers.every((h) => h["user-agent"] === USER_AGENT), "Wikimedia requires an identifying User-Agent");
});

test("Wikidata + matching: 'The Office' is genuinely ambiguous — two Netflix-listed series share the name", async () => {
  const http = replay();
  await wikidataSearch(http, SPARQL, "Glass Onion");
  await wikidataSearch(http, SPARQL, "Ozark");
  const offices = await wikidataSearch(http, SPARQL, "The Office");
  const named = offices.filter((o) => normalizeTitle(o.title) === "office");
  assert.ok(named.length >= 2);
  const outcome = matchGroup(
    { candidates: ["The Office"], episodic: true, firstWatched: "2019-06-01" },
    named.map((o) => ({ id: o.sourceRef, title: o.title, kind: o.kind, ...(o.year ? { year: o.year } : {}), netflixListed: !!o.ids.netflix, normTitles: [normalizeTitle(o.title)] })),
  );
  assert.equal(outcome.status, "ambiguous");
  assert.equal(outcome.suggested, undefined, "two Netflix-listed candidates: no suggestion, the person chooses");
  assert.ok(outcome.candidates.some((c) => c.excluded?.includes("2024")), "a 2024 remake is excluded for a 2019 viewing");
});

test("TVmaze: series poster, seasons, rating, cast and episodes; merged with Wikidata under one identity", async () => {
  const http = replay();
  await wikidataSearch(http, SPARQL, "Glass Onion");
  const ozarkWd = (await wikidataSearch(http, SPARQL, "Ozark")).find((o) => o.title === "Ozark")!;
  const ozark = (await tvmazeShow(http, TVMAZE, ozarkWd.ids.tvmaze!))!;
  assert.equal(ozark.seasons, 4);
  assert.match(ozark.posterUrl!, /^https:\/\/static\.tvmaze\.com\//);
  assert.deepEqual(ozark.rating, { value: 8.2, scale: 10, source: "TVmaze community rating" });
  assert.ok(ozark.cast.includes("Jason Bateman"));
  const eps = await tvmazeEpisodes(http, TVMAZE, "13417");
  assert.equal(eps.length, 44);
  assert.deepEqual(eps[0], { season: 1, number: 1, name: "Sugarwood", airdate: "2017-07-21", runtime: 60 });

  const merged = mergeRecords([ozarkWd, ozark]);
  assert.equal(merged.kind, "series");
  assert.equal(merged.provenance.posterUrl, "tvmaze");
  assert.equal(merged.provenance.releaseDate, "wikidata");
  assert.ok(merged.genres.includes("Crime"));
  assert.ok(merged.moods.includes("Suspenseful"));
});

test("TMDB normalizer (sample written from TMDB's documented schema, not a live response): JustWatch availability by region", () => {
  const t = tmdbMovieRecord(
    {
      id: 661374,
      title: "Glass Onion: A Knives Out Mystery",
      original_title: "Glass Onion: A Knives Out Mystery",
      overview: "World-famous detective Benoit Blanc heads to Greece…",
      release_date: "2022-11-23",
      runtime: 140,
      genres: [{ id: 35, name: "Comedy" }, { id: 80, name: "Crime" }, { id: 9648, name: "Mystery" }],
      poster_path: "/vDGr1YdrlfbU9wxTOdpf3zChmv9.jpg",
      vote_average: 7.1,
      vote_count: 6000,
      imdb_id: "tt11564570",
      original_language: "en",
      production_countries: [{ iso_3166_1: "US", name: "United States of America" }],
      credits: { cast: [{ name: "Daniel Craig" }], crew: [{ job: "Director", name: "Rian Johnson" }] },
      release_dates: { results: [{ iso_3166_1: "US", release_dates: [{ certification: "PG-13" }] }] },
      "watch/providers": { results: { US: { link: "https://www.themoviedb.org/movie/661374/watch?locale=US", flatrate: [{ provider_id: 8 }] }, GB: { flatrate: [{ provider_id: 8 }] } } },
    },
    ["US"],
  );
  assert.equal(t.posterUrl, "https://image.tmdb.org/t/p/w342/vDGr1YdrlfbU9wxTOdpf3zChmv9.jpg");
  assert.equal(t.contentRating, "PG-13");
  assert.deepEqual(t.availability, [
    { provider: "netflix", region: "US", type: "subscription", launchUrl: "https://www.themoviedb.org/movie/661374/watch?locale=US", launchKind: "aggregator", basis: "tmdb-justwatch" },
  ]);
});

test("Wikidata: a title whose only label is 'mul' (no 'en' copy) is kept, not dropped", () => {
  // Wikidata stores many labels only under "mul"; e.g. live, Q174555 had {"mul":"Madagascar"} and no "en" label.
  const m = new Map<string, string[]>([
    ["type", ["Q11424"]],
    ["labelMul", ["Madagascar"]],
    ["netflix", ["60036202"]],
  ]);
  const t = wikidataRecord("Q174555", m);
  assert.equal(t?.title, "Madagascar");
  m.set("label", ["Madagascar (en)"]);
  assert.equal(wikidataRecord("Q174555", m)?.title, "Madagascar (en)", "an English label wins when present");
});
