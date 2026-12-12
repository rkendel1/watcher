/** Pure business rules: no app, no storage. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalGenres, inferMoods, subgenreLabel } from "../shared/genres.js";
import { groupHistory, parseCsv, parseNetflixHistory, parseNetflixTitle } from "../shared/netflix-csv.js";
import { matchGroup, type MatchCandidate } from "../shared/match.js";
import { normalizeTitle } from "../shared/text.js";
import { progressLabel, transition } from "../shared/domain.js";
import { matchesFilter, recommend, type CardFields } from "../shared/catalog.js";

test("genres: source labels map onto the canonical vocabulary; moods are inferred from it", () => {
  assert.deepEqual(canonicalGenres(["crime thriller film", "drama film"]), ["Crime", "Drama", "Thriller"]);
  assert.deepEqual(canonicalGenres(["science fiction film"]), ["Science Fiction"]);
  assert.deepEqual(canonicalGenres(["Drama", "Crime", "Thriller"]), ["Crime", "Drama", "Thriller"]);
  assert.equal(subgenreLabel("crime thriller film"), "crime thriller");
  assert.ok(inferMoods(["Thriller"]).includes("Suspenseful"));
  assert.ok(!inferMoods(["Family", "Horror"]).includes("Feel-good"), "a family horror film is not feel-good");
});

test("titles normalize independent of case, accents, punctuation and leading articles", () => {
  assert.equal(normalizeTitle("The Queen’s Gambit"), "queens gambit");
  assert.equal(normalizeTitle("Love, Death & Robots"), "love death and robots");
  assert.equal(normalizeTitle("Amélie"), "amelie");
});

test("CSV: quotes, embedded commas, CRLF and BOM", () => {
  assert.deepEqual(parseCsv('﻿Title,Date\r\n"Love, Death & Robots: Volume 1: Sonnie\'s Edge","3/15/19"\r\n'), [
    ["Title", "Date"],
    ["Love, Death & Robots: Volume 1: Sonnie's Edge", "3/15/19"],
  ]);
});

test("viewing-history format: date order is detected from the file and reported", () => {
  const us = parseNetflixHistory('Title,Date\n"Ozark: Season 1: Sugarwood","12/25/23"\n"Glass Onion: A Knives Out Mystery","1/2/24"\n');
  assert.equal(us.format, "viewing-history");
  assert.deepEqual(us.dateOrder, { order: "MDY", proven: true });
  assert.equal(us.rows[1]!.date, "2024-01-02");
  const eu = parseNetflixHistory('Title,Date\n"Ozark: Season 1: Sugarwood","25/12/2023"\n');
  assert.deepEqual(eu.dateOrder, { order: "DMY", proven: true });
  assert.equal(eu.rows[0]!.date, "2023-12-25");
  const unknown = parseNetflixHistory('Title,Date\n"Ozark: Season 1: Sugarwood","1/2/24"\n');
  assert.equal(unknown.dateOrder!.proven, false);
  assert.throws(() => parseNetflixHistory("Name,When\nx,y\n"), /not a Netflix viewing-history file/);
});

test("viewing-activity format: trailers are skipped; bookmark and profile kept", () => {
  const csv = [
    "Profile Name,Start Time,Duration,Attributes,Title,Supplemental Video Type,Device Type,Bookmark,Latest Bookmark,Country",
    "Randy,2024-01-03 02:10:00,01:55:00,,Glass Onion: A Knives Out Mystery,,Fire TV,02:15:00,02:15:00,US (United States)",
    "Randy,2024-01-02 20:00:00,00:01:30,,Glass Onion: A Knives Out Mystery (Trailer),TRAILER,Fire TV,00:01:30,00:01:30,US (United States)",
  ].join("\n");
  const p = parseNetflixHistory(csv);
  assert.equal(p.format, "viewing-activity");
  assert.equal(p.rows.length, 1);
  assert.equal(p.rows[0]!.bookmarkSeconds, 8100);
  assert.equal(p.rows[0]!.profile, "Randy");
  assert.match(p.skipped[0]!.reason, /trailer/);
});

test("Netflix titles: season markers, limited series, colon-titled movies", () => {
  assert.deepEqual(parseNetflixTitle("Ozark: Season 1: Sugarwood"), { candidates: ["Ozark"], episodic: true, season: 1, seasonLabel: "Season 1", episodeTitle: "Sugarwood" });
  assert.equal(parseNetflixTitle("The Queen's Gambit: Limited Series: Openings").season, 1);
  const movie = parseNetflixTitle("Glass Onion: A Knives Out Mystery");
  assert.equal(movie.episodic, false);
  assert.deepEqual(movie.candidates, ["Glass Onion: A Knives Out Mystery", "Glass Onion"]);
  const named = parseNetflixTitle("Stranger Things: Stranger Things 2: Chapter One: MADMAX");
  assert.equal(named.episodic, true);
  assert.equal(named.candidates[0], "Stranger Things");
});

test("grouping: episodes of one show form one group; a two-part title shared with episodes is a show", () => {
  const rows = parseNetflixHistory(
    [
      "Title,Date",
      '"Black Mirror: Season 1: The National Anthem","1/5/24"',
      '"Black Mirror: Bandersnatch","1/6/24"',
      '"Glass Onion: A Knives Out Mystery","1/7/24"',
      '"Ozark: Season 1: Sugarwood","1/8/24"',
      '"Ozark: Season 1: Blue Cat","1/9/24"',
    ].join("\n"),
  ).rows;
  const groups = groupHistory(rows);
  const names = groups.map((g) => `${g.key}:${g.rows.length}`).sort();
  assert.deepEqual(names, ["m:glass onion a knives out mystery:1", "s:black mirror:2", "s:ozark:2"]);
});

const cand = (id: string, title: string, kind: "movie" | "series", year: number, netflixListed = false): MatchCandidate => ({
  id,
  title,
  kind,
  year,
  netflixListed,
  normTitles: [normalizeTitle(title)],
});

test("matching: one candidate matches; remakes are ambiguous with the Netflix-listed one suggested", () => {
  const ozark = matchGroup({ candidates: ["Ozark"], episodic: true, firstWatched: "2024-01-08" }, [cand("o", "Ozark", "series", 2017, true)]);
  assert.equal(ozark.status, "matched");
  assert.equal(ozark.titleId, "o");

  const office = matchGroup({ candidates: ["The Office"], episodic: true, firstWatched: "2020-03-01" }, [
    cand("uk", "The Office", "series", 2001),
    cand("us", "The Office", "series", 2005, true),
  ]);
  assert.equal(office.status, "ambiguous");
  assert.equal(office.suggested, "us");

  const none = matchGroup({ candidates: ["Nope"], episodic: false, firstWatched: "2020-01-01" }, []);
  assert.equal(none.status, "unmatched");
});

test("matching: a title released after it was watched is excluded; kind breaks ties", () => {
  const r = matchGroup({ candidates: ["Dune"], episodic: false, firstWatched: "2019-05-01" }, [
    cand("dune84", "Dune", "movie", 1984),
    cand("dune21", "Dune", "movie", 2021, true),
    cand("dune00", "Dune", "series", 2000),
  ]);
  assert.equal(r.status, "matched");
  assert.equal(r.titleId, "dune84");
  assert.match(r.candidates.find((c) => c.id === "dune21")!.excluded!, /after it was first watched/);
  const movieFirst = matchGroup({ candidates: ["Glass Onion: A Knives Out Mystery", "Glass Onion"], episodic: false, firstWatched: "2023-01-01" }, [
    cand("g", "Glass Onion: A Knives Out Mystery", "movie", 2022, true),
  ]);
  assert.equal(movieFirst.titleId, "g");
});

test("state transitions set dates deterministically; restarting a completed title is a rewatch", () => {
  const started = transition(null, "in_progress", 100);
  assert.deepEqual(started, { state: "in_progress", startedAt: 100, rewatch: false });
  const paused = transition(started, "paused", 150);
  assert.equal(paused.startedAt, 100);
  const done = transition(paused, "completed", 200);
  assert.deepEqual(done, { state: "completed", startedAt: 100, completedAt: 200, rewatch: false });
  const again = transition(done, "in_progress", 300);
  assert.equal(again.rewatch, true);
  assert.equal(again.startedAt, 300);
  assert.deepEqual(transition(again, "not_started", 400), { state: "not_started", rewatch: false });
  assert.equal(progressLabel({ season: 2, episode: 5, percent: 40, runtimeMinutes: 50 }), "S2 · E5 · 40% · 30 min left");
});

const card = (id: string, over: Partial<CardFields> = {}): CardFields => ({
  id,
  kind: "movie",
  title: id,
  year: 2021,
  genres: ["Crime", "Thriller"],
  moods: ["Suspenseful", "Dark"],
  cast: [],
  directors: [],
  countries: [],
  languages: [],
  providers: ["netflix"],
  notability: 10,
  runtimeMinutes: 110,
  ...over,
});

test("filters combine; started and completed titles can be filtered out", () => {
  const f = { genres: ["Crime", "Thriller"], yearFrom: 2020, runtimeMax: 120, excludeStates: ["started" as const, "completed" as const] };
  assert.equal(matchesFilter(card("a"), f, undefined), true);
  assert.equal(matchesFilter(card("a"), f, "in_progress"), false);
  assert.equal(matchesFilter(card("a"), f, "completed"), false);
  assert.equal(matchesFilter(card("a", { year: 2015 }), f, undefined), false);
  assert.equal(matchesFilter(card("a", { runtimeMinutes: undefined }), f, undefined), false, "unknown runtime does not pass a runtime limit");
  assert.equal(matchesFilter(card("a", { ratingValue: 8.2, ratingScale: 10 }), { minRating: 8 }, undefined), true);
  assert.equal(matchesFilter(card("a"), { minRating: 8 }, undefined), false, "unknown rating does not pass a rating filter");
});

test("recommendations exclude finished, abandoned, dismissed and started titles, and say why", () => {
  const cards = [card("done"), card("quit"), card("nope"), card("watching"), card("fresh", { ratingValue: 8.4, ratingScale: 10 }), card("comedy", { genres: ["Comedy"], moods: ["Funny"] })];
  const signals = [
    { titleId: "done", state: "completed" as const, genres: ["Crime"] },
    { titleId: "quit", state: "abandoned" as const, genres: ["Crime"] },
    { titleId: "nope", state: "not_interested" as const, genres: ["Crime"] },
    { titleId: "watching", state: "in_progress" as const, genres: ["Crime"] },
    { titleId: "comedy", state: "not_started" as const, genres: ["Comedy"], onWatchlist: true },
  ];
  const prefs = { genres: ["Crime"], dislikedGenres: [], moods: [], providers: ["netflix"] };
  const recs = recommend(cards, signals, prefs, { count: 5, year: 2026 });
  assert.deepEqual(recs.map((r) => r.id).sort(), ["comedy", "fresh"]);
  assert.ok(recs.find((r) => r.id === "fresh")!.reasons.some((r) => r.includes("Crime")));
  assert.ok(recs.find((r) => r.id === "comedy")!.reasons.includes("On your watchlist"));
  const rewatch = recommend(cards, signals, prefs, { count: 10, year: 2026, includeRewatch: true });
  assert.ok(rewatch.some((r) => r.id === "done"));
  const funny = recommend(cards, signals, prefs, { count: 10, year: 2026, moods: ["Funny"] });
  assert.deepEqual(funny.map((r) => r.id), ["comedy"]);
});

test("Netflix qualifiers: 'The Office (U.S.)' is also tried as 'The Office'", () => {
  const p = parseNetflixTitle("The Office (U.S.): Season 2: The Dundies");
  assert.deepEqual(p.candidates, ["The Office (U.S.)", "The Office"]);
  assert.equal(p.season, 2);
  assert.deepEqual(parseNetflixTitle("Madagascar").candidates, ["Madagascar"]);
});

test("matching: a title found only by dropping Netflix's qualifier goes to review unless a year qualifier agrees", () => {
  const office = (id: string, year: number) => ({ id, title: "The Office", kind: "series" as const, normTitles: [normalizeTitle("The Office")], year, netflixListed: true });
  const us = matchGroup({ candidates: ["The Office (U.S.)", "The Office"], episodic: true, firstWatched: "2023-02-20" }, [office("uk", 2001)]);
  assert.equal(us.status, "ambiguous", "only the UK show is in the catalog: it must not be matched silently");
  assert.equal(us.suggested, "uk");
  const dated = matchGroup({ candidates: ["Unsolved Mysteries (2020)", "Unsolved Mysteries"], episodic: true, firstWatched: "2021-01-01" }, [
    { id: "um", title: "Unsolved Mysteries", kind: "series", normTitles: [normalizeTitle("Unsolved Mysteries")], year: 2020, netflixListed: true },
  ]);
  assert.equal(dated.status, "matched");
});
