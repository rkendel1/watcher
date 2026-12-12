/**
 * Records real responses from the keyless catalog sources into tests/fixtures/, for adapter tests.
 * Run: NODE_USE_ENV_PROXY=1 node --import tsx scripts/record-fixtures.ts   (the env var only matters behind a proxy)
 *
 * Fixtures are copies of live data with their retrieval time; they are used only by tests, never by the app.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { tvmazeEpisodes, tvmazeSearch, tvmazeShow, wikidataSearch, type HttpPort } from "../feltkit/_sources.js";

const SPARQL = "https://query.wikidata.org/sparql";
const TVMAZE = "https://api.tvmaze.com";
const dir = new URL("../tests/fixtures/", import.meta.url);
mkdirSync(dir, { recursive: true });

const recorded: Array<{ url: string; status: number; body: string }> = [];
const http: HttpPort = async (url, init) => {
  const res = await fetch(url, { headers: init?.headers ?? {} });
  const body = await res.text();
  recorded.push({ url, status: res.status, body });
  return new Response(body, { status: res.status, headers: { "content-type": "application/json" } });
};

// Found by search (not by guessed ids): Glass Onion (movie), Ozark (series), The Office (US and UK: ambiguous).
for (const q of ["Glass Onion", "Ozark", "The Office"]) {
  const found = await wikidataSearch(http, SPARQL, q);
  console.log(`wikidata search "${q}":`, found.map((d) => `${d.title} (${d.kind}, ${d.year}, ${d.countries.join("/")}) netflix=${d.ids.netflix?.[0] ?? "-"} tvmaze=${d.ids.tvmaze ?? "-"}`));
}
const show = await tvmazeShow(http, TVMAZE, "13417");
console.log("tvmaze show:", show?.title, show?.seasons, show?.posterUrl, show?.rating);
const eps = await tvmazeEpisodes(http, TVMAZE, "13417");
console.log("tvmaze episodes:", eps.length, eps[0]);
const tvs = await tvmazeSearch(http, TVMAZE, "ozark");
console.log("tvmaze search:", tvs.map((t) => t.title).slice(0, 3));

writeFileSync(
  new URL("sources.json", dir),
  JSON.stringify({ note: "Live responses recorded by scripts/record-fixtures.ts for adapter tests.", recordedAt: new Date().toISOString(), responses: recorded }, null, 1) + "\n",
);
console.log(`recorded ${recorded.length} responses`);
