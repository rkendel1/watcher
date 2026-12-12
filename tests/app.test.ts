/**
 * Watchwell's data flows through the real application (createTestApp: an isolated FeltDB per test). Catalog sources
 * are served from recorded live responses by tests/_replay-server.ts; everything else is the real app.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createTestApp } from "@feltdb/feltkit/testing";
import { api } from "../feltkit/_generated/api.js";
import { startReplayServer } from "./_replay-server.js";

let replay: Awaited<ReturnType<typeof startReplayServer>>;
before(async () => {
  replay = await startReplayServer();
  process.env.WATCHWELL_WIKIDATA_SPARQL_URL = `${replay.url}/sparql`;
  process.env.WATCHWELL_TVMAZE_URL = `${replay.url}/tvmaze`;
  // TMDB is not configured in tests: no credential is set, so its calls report "not configured".
  delete process.env.FELTKIT_CREDENTIAL_TMDB;
});
after(() => replay.close());

/** Sync the recorded Netflix-listed titles into a fresh app. */
async function synced() {
  const t = await createTestApp();
  const ada = t.as("ada");
  const { runId, total } = await ada.action(api.sync.start, {});
  let done = false;
  for (let i = 0; i < 10 && !done; i++) done = (await ada.action(api.sync.step, { runId, size: 40 })).done;
  assert.ok(done, "the sync finished");
  return { t, ada, grace: t.as("grace"), total };
}

async function titleId(who: { query: Function }, text: string, kind?: "movie" | "series"): Promise<string> {
  const r = await who.query(api.catalog.search, { text, ...(kind ? { kind } : {}) });
  assert.ok(r.items.length, `"${text}" is in the catalog`);
  return r.items[0].id;
}

test("catalog sync: Netflix-listed titles arrive with real metadata, one identity each, and a rerun adds no duplicates", async () => {
  const { t, ada, total } = await synced();
  try {
    assert.equal(total, 4, "Glass Onion, Ozark, The Office (US) and The Office (UK) are the recorded Netflix-listed items");
    const facets = await ada.query(api.catalog.facets, {});
    assert.equal(facets.counts.total, 4);

    const glass = await ada.query(api.catalog.title, { id: await titleId(ada, "glass onion") });
    assert.equal(glass.title.kind, "movie");
    assert.equal(glass.title.year, 2022);
    assert.ok(glass.title.directors.includes("Rian Johnson"));
    const nf = glass.availability.find((a: any) => a.provider === "netflix")!;
    assert.equal(nf.launch!.url, "https://www.netflix.com/title/81458416");
    assert.equal(nf.launch!.kind, "direct");
    assert.equal(nf.type, "listing");
    assert.match(nf.basisText, /Wikidata/);
    assert.ok(nf.verifiedAt > 0, "availability carries its verification time");
    assert.ok(glass.identifiers.some((i: any) => i.scheme === "imdb"));

    // Series were enriched from TVmaze during the sync: artwork and rating, with provenance.
    const ozark = await ada.query(api.catalog.title, { id: await titleId(ada, "ozark") });
    assert.equal(ozark.title.seasons, 4);
    assert.equal(ozark.title.provenance.posterUrl, "tvmaze");
    assert.ok(ozark.title.sources.includes("tvmaze") && ozark.title.sources.includes("wikidata"));

    // Run it again: identities are reused.
    const again = await ada.action(api.sync.start, {});
    let done = false;
    while (!done) done = (await ada.action(api.sync.step, { runId: again.runId })).done;
    assert.equal((await ada.query(api.catalog.facets, {})).counts.total, 4);
  } finally {
    await t.close();
  }
});

test("search and lookup: real titles found by title and person; lookup joins TVmaze to the same identity", async () => {
  const { t, ada } = await synced();
  try {
    const byPerson = await ada.query(api.catalog.search, { text: "Jason Bateman" });
    assert.ok(byPerson.items.some((c: any) => c.title === "Ozark"), "search by actor");
    const offices = await ada.query(api.catalog.search, { text: "The Office" });
    assert.equal(offices.items.filter((c: any) => c.title === "The Office").length, 2, "two distinct identities share the name");

    // A live lookup returns Ozark from Wikidata and TVmaze; both resolve to the title already synced.
    const before = (await ada.query(api.catalog.facets, {})).counts.total;
    const r = await ada.action(api.catalog.lookup, { text: "Ozark" });
    const ozarkId = await titleId(ada, "ozark", "series");
    assert.ok(r.titleIds.includes(ozarkId));
    const ozarks = (await ada.query(api.catalog.search, { text: "ozark" })).items.filter((c: any) => c.title === "Ozark");
    assert.equal(ozarks.length, 1, "no duplicate content identity");
    assert.ok((await ada.query(api.catalog.facets, {})).counts.total >= before);

    // Episodes for the progress picker.
    const refreshed = await ada.action(api.catalog.refresh, { id: ozarkId });
    assert.equal(refreshed.episodes, 44);
    const detail = await ada.query(api.catalog.title, { id: ozarkId });
    assert.equal(detail.seasons.length, 4);
    assert.equal(detail.seasons[0].episodes[0].name, "Sugarwood");
  } finally {
    await t.close();
  }
});

test("viewing state and progress: transitions, progress on cards, and filtering out started and completed titles", async () => {
  const { t, ada } = await synced();
  try {
    const ozark = await titleId(ada, "ozark");
    const glass = await titleId(ada, "glass onion");
    await ada.mutation(api.library.setProgress, { titleId: ozark, season: 2, episode: 3, episodeTitle: "Once a Langmore" });
    const card = (await ada.query(api.catalog.discover, { kind: "series" })).items.find((c: any) => c.id === ozark)!;
    assert.equal(card.state, "in_progress", "progress starts a title");
    assert.deepEqual([card.progress!.season, card.progress!.episode], [2, 3]);

    await ada.mutation(api.library.setState, { titleId: ozark, state: "paused" });
    await ada.mutation(api.library.setState, { titleId: glass, state: "completed" });
    await assert.rejects(ada.mutation(api.library.setProgress, { titleId: glass, season: 1 }), /no seasons/);

    const fresh = await ada.query(api.catalog.discover, { excludeStates: ["started", "completed"] });
    assert.ok(!fresh.items.some((c: any) => c.id === ozark || c.id === glass));
    assert.equal(fresh.items.length, 2);

    const lib = await ada.query(api.library.list, {});
    const g = lib.items.find((i: any) => i.card.id === glass)!;
    assert.equal(g.entry.state, "completed");
    assert.ok(g.entry.completedAt && g.entry.startedAt);

    // Restarting a completed title is a rewatch.
    const re = await ada.mutation(api.library.setState, { titleId: glass, state: "in_progress" });
    assert.equal(re.rewatch, true);
    await ada.mutation(api.library.update, { titleId: glass, rating: 9, liked: "like", notes: "Twice now." });
    const home = await ada.query(api.home.overview, {});
    assert.deepEqual(home.continueWatching.map((c: any) => c.id), [glass]);
    assert.deepEqual(home.pickUp.map((c: any) => c.id), [ozark], "a paused title is picked up later");
  } finally {
    await t.close();
  }
});

test("watchlist: one entry per identity, priority and notes, availability shown", async () => {
  const { t, ada } = await synced();
  try {
    const glass = await titleId(ada, "glass onion");
    assert.deepEqual(await ada.mutation(api.watchlist.add, { titleId: glass, priority: "high", notes: "Friday" }), { added: true });
    assert.deepEqual(await ada.mutation(api.watchlist.add, { titleId: glass }), { added: false });
    const list = await ada.query(api.watchlist.list, {});
    assert.equal(list.length, 1);
    assert.equal(list[0].priority, "high");
    assert.deepEqual(list[0].card.providers, ["netflix"]);
    assert.ok(list[0].availabilityVerifiedAt);
    assert.deepEqual(list[0].noLongerListed, []);
    assert.equal((await ada.query(api.watchlist.list, { kind: "series" })).length, 0);
    await ada.mutation(api.watchlist.remove, { titleId: glass });
    assert.equal((await ada.query(api.watchlist.list, {})).length, 0);
  } finally {
    await t.close();
  }
});

const HISTORY = [
  "Title,Date",
  '"Ozark: Season 1: Sugarwood","1/3/24"',
  '"Ozark: Season 1: Blue Cat","1/4/24"',
  '"Glass Onion: A Knives Out Mystery","1/5/24"',
  '"The Office: Season 2: The Dundies","1/6/24"',
  '"The Office: Season 2: Sexual Harassment","1/7/24"',
  '"Some Title Nobody Has: Season 1: Pilot","1/8/24"',
  '"Some Title Nobody Has: Season 1: Two","1/9/24"',
].join("\n");

test("Netflix import: matching, ambiguity review, conservative states, no duplicates on re-import, corrections", async () => {
  const { t, ada } = await synced();
  try {
    const ozark = await titleId(ada, "ozark", "series");
    await ada.action(api.catalog.refresh, { id: ozark }); // episodes known: "Blue Cat" resolves to E2
    const created = await ada.mutation(api.imports.create, { fileName: "NetflixViewingHistory.csv", text: HISTORY });
    assert.deepEqual([created.matched, created.ambiguous, created.unmatched], [2, 1, 1]);

    let review = await ada.query(api.imports.get, { importId: created.importId });
    const office = review.groups.find((g: any) => g.name === "The Office")!;
    assert.equal(office.status, "ambiguous");
    assert.equal(office.candidates.length, 2);
    assert.equal(office.suggested, null, "both are on Netflix: the person decides");

    const result = await ada.mutation(api.imports.commit, { importId: created.importId });
    assert.equal(result.events, 3, "Ozark ×2 and Glass Onion; ambiguous and unmatched wait");
    assert.equal(result.pendingReview, 2);

    const lib = await ada.query(api.library.list, {});
    const oz = lib.items.find((i: any) => i.card.id === ozark)!;
    assert.equal(oz.entry.state, "in_progress");
    assert.equal(oz.entry.basis, "imported");
    assert.deepEqual([oz.card.progress!.season, oz.card.progress!.episode, oz.card.progress!.episodeTitle], [1, 2, "Blue Cat"]);
    const gl = lib.items.find((i: any) => i.card.title.startsWith("Glass Onion"))!;
    assert.notEqual(gl.entry.state, "completed", "appearing in history is not finishing it");
    assert.equal(gl.entry.basis, "unconfirmed");
    const home = await ada.query(api.home.overview, {});
    assert.equal(home.unconfirmedCount, 1);
    assert.ok(!home.continueWatching.some((c: any) => c.id === gl.card.id), "unconfirmed titles are asked about, not listed as in progress");

    // Resolve the ambiguous group: the US Office (2005).
    const us = office.candidates.find((c: any) => c.card.year === 2005)!;
    await ada.mutation(api.imports.choose, { groupId: office.id, titleId: us.id });
    // Re-import the same file: nothing is added twice.
    const again = await ada.mutation(api.imports.create, { fileName: "NetflixViewingHistory.csv", text: HISTORY });
    const r2 = await ada.mutation(api.imports.commit, { importId: again.importId });
    assert.equal(r2.events, 0);
    assert.equal(r2.duplicates, 3);

    // Correct a committed match: the Office events move to the UK series and the wrong entry disappears.
    review = await ada.query(api.imports.get, { importId: created.importId });
    const uk = office.candidates.find((c: any) => c.card.year === 2001)!;
    await ada.mutation(api.imports.commit, { importId: (await ada.mutation(api.imports.create, { fileName: "x.csv", text: HISTORY })).importId }); // a third import: still nothing new
    const officeGroup = review.groups.find((g: any) => g.name === "The Office")!;
    assert.equal(officeGroup.status, "confirmed");
    // Commit the confirmed group through a fresh import of just those rows, then correct it.
    const only = await ada.mutation(api.imports.create, { fileName: "office.csv", text: ["Title,Date", '"The Office: Season 2: The Dundies","1/6/24"'].join("\n") });
    const g = (await ada.query(api.imports.get, { importId: only.importId })).groups[0];
    await ada.mutation(api.imports.choose, { groupId: g.id, titleId: us.id });
    await ada.mutation(api.imports.commit, { importId: only.importId });
    assert.ok((await ada.query(api.catalog.title, { id: us.id })).history.length === 1);
    await ada.mutation(api.imports.choose, { groupId: g.id, titleId: uk.id });
    assert.equal((await ada.query(api.catalog.title, { id: us.id })).history.length, 0);
    assert.equal((await ada.query(api.catalog.title, { id: uk.id })).history.length, 1);
    assert.equal((await ada.query(api.catalog.title, { id: us.id })).library, null, "the imported-only entry on the wrong title is removed");
    const ukHist = (await ada.query(api.catalog.title, { id: uk.id })).history[0];
    assert.equal(ukHist.rawTitle, "The Office: Season 2: The Dundies", "original text kept as provenance");
    assert.equal(ukHist.rawDate, "1/6/24");
  } finally {
    await t.close();
  }
});

test("import lookup: unmatched titles are searched at the sources and matched again", async () => {
  const t = await createTestApp();
  try {
    const ada = t.as("ada");
    // An empty catalog: nothing matches until the sources are asked.
    const created = await ada.mutation(api.imports.create, { fileName: "h.csv", text: ["Title,Date", '"Glass Onion: A Knives Out Mystery","1/5/24"'].join("\n") });
    assert.equal(created.unmatched, 1);
    const r = await ada.action(api.imports.resolve, { importId: created.importId });
    assert.equal(r.found, 1);
    const g = (await ada.query(api.imports.get, { importId: created.importId })).groups[0];
    assert.equal(g.status, "matched");
  } finally {
    await t.close();
  }
});

test("recommendations: a short explained list that leaves out watched, started and dismissed titles", async () => {
  const { t, ada } = await synced();
  try {
    const ozark = await titleId(ada, "ozark");
    const glass = await titleId(ada, "glass onion");
    await ada.mutation(api.prefs.set, { genres: ["Comedy"], providers: ["netflix"] });
    await ada.mutation(api.library.setState, { titleId: ozark, state: "in_progress" });
    await ada.mutation(api.library.setState, { titleId: glass, state: "not_interested" });
    const recs = await ada.query(api.home.tonight, { count: 5 });
    const ids = recs.items.map((c: any) => c.id);
    assert.ok(!ids.includes(ozark) && !ids.includes(glass));
    assert.equal(ids.length, 2, "the two Offices remain");
    assert.ok(recs.items.every((c: any) => c.reasons?.length), "each pick says why");
    assert.ok(recs.items[0]!.reasons!.some((r: string) => /Comedy|Netflix/.test(r)));
    const movies = await ada.query(api.home.tonight, { kind: "movie" });
    assert.equal(movies.items.length, 0);
  } finally {
    await t.close();
  }
});

test("ownership: people see and change only their own library, imports and watchlist", async () => {
  const { t, ada, grace } = await synced();
  try {
    const glass = await titleId(ada, "glass onion");
    await ada.mutation(api.library.setState, { titleId: glass, state: "completed" });
    await ada.mutation(api.watchlist.add, { titleId: glass });
    const imp = await ada.mutation(api.imports.create, { fileName: "h.csv", text: HISTORY });

    assert.equal((await grace.query(api.library.list, {})).items.length, 0);
    assert.equal((await grace.query(api.watchlist.list, {})).length, 0);
    const graceCard = (await grace.query(api.catalog.search, { text: "glass onion" })).items[0];
    assert.equal(graceCard.state, undefined, "Ada's state is not on Grace's cards");
    await assert.rejects(grace.query(api.imports.get, { importId: imp.importId }), (e: any) => ["FORBIDDEN", "NOT_FOUND"].includes(e.code));
    await assert.rejects(grace.mutation(api.imports.commit, { importId: imp.importId }), (e: any) => ["FORBIDDEN", "NOT_FOUND"].includes(e.code));
    const group = (await ada.query(api.imports.get, { importId: imp.importId })).groups[0];
    await assert.rejects(grace.mutation(api.imports.choose, { groupId: group.id, skip: true }), (e: any) => ["FORBIDDEN", "NOT_FOUND"].includes(e.code));

    // Only operators sync; nobody calls ingest directly; anonymous callers have no library.
    await assert.rejects(grace.action(api.sync.start, {}), (e: any) => e.code === "FORBIDDEN");
    await assert.rejects(grace.mutation(api.catalog.ingest, { payload: "[]" }), (e: any) => (console.log("ingest refusal:", e.code), /No query or mutation named "catalog:ingest"/.test(e.message)));
    await assert.rejects(t.query(api.library.list, {}), (e: any) => e.code === "UNAUTHORIZED");
  } finally {
    await t.close();
  }
});

test("durability: the personal library survives a restart", async () => {
  const { t, ada } = await synced();
  try {
    const ozark = await titleId(ada, "ozark");
    await ada.mutation(api.library.setProgress, { titleId: ozark, season: 3, episode: 1 });
    await ada.mutation(api.library.update, { titleId: ozark, notes: "Keep going" });
    await t.restart();
    const lib = await t.as("ada").query(api.library.list, {});
    assert.equal(lib.items[0].entry.notes, "Keep going");
    assert.equal(lib.items[0]!.card.progress!.season, 3);
  } finally {
    await t.close();
  }
});
