/**
 * A loopback server that answers catalog-source requests from REAL recorded responses (tests/fixtures/sources.json).
 *  - exact URL matches are replayed as recorded;
 *  - a Wikidata details query (VALUES ?item {…}) is answered with the recorded bindings of the requested items;
 *  - the Netflix listing query is answered with listing rows for the recorded Netflix-listed items.
 * Nothing here invents catalog data: every value comes from a recorded live response.
 */
import { createServer, type Server } from "node:http";
import { readFileSync } from "node:fs";

type Binding = Record<string, { type: string; value: string; datatype?: string; "xml:lang"?: string }>;

const fixtures = JSON.parse(readFileSync(new URL("./fixtures/sources.json", import.meta.url), "utf8")) as {
  responses: Array<{ url: string; status: number; body: string }>;
};

function recordedDetailBindings(): Binding[] {
  const out: Binding[] = [];
  for (const r of fixtures.responses) {
    if (!r.url.startsWith("https://query.wikidata.org/") || !(new URL(r.url).searchParams.get("query") ?? "").includes("VALUES ?item")) continue;
    try {
      out.push(...(JSON.parse(r.body).results.bindings as Binding[]));
    } catch {
      /* not JSON */
    }
  }
  return out;
}

export async function startReplayServer(): Promise<{ url: string; requests: string[]; close: () => Promise<void> }> {
  const details = recordedDetailBindings();
  const requests: string[] = [];
  const server: Server = createServer((req, res) => {
    const path = req.url ?? "/";
    requests.push(path);
    const json = (body: unknown, status = 200) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    };
    if (path.startsWith("/tvmaze/")) {
      const want = `https://api.tvmaze.com/${path.slice("/tvmaze/".length)}`.toLowerCase();
      const rec = fixtures.responses.find((r) => r.url.toLowerCase() === want);
      return rec ? json(rec.body, rec.status) : json({ name: "Not Found", status: 404 }, 404);
    }
    if (path.startsWith("/sparql")) {
      const query = new URL(path, "http://x").searchParams.get("query") ?? "";
      const exact = fixtures.responses.find((r) => r.url.startsWith("https://query.wikidata.org/sparql") && new URL(r.url).searchParams.get("query") === query);
      if (exact) return json(exact.body, exact.status);
      // An entity search is keyed by its search term (the app's result limit may differ from the recording's).
      const term = /mwapi:search "([^"]*)"/.exec(query)?.[1];
      if (term) {
        const rec = fixtures.responses.find((r) => r.url.startsWith("https://query.wikidata.org/sparql") && /mwapi:search "([^"]*)"/.exec(new URL(r.url).searchParams.get("query") ?? "")?.[1]?.toLowerCase() === term.toLowerCase());
        return rec ? json(rec.body, rec.status) : json({ head: { vars: ["item"] }, results: { bindings: [] } });
      }
      const values = /VALUES \?item \{([^}]*)\}/.exec(query);
      if (values) {
        const wanted = new Set(values[1]!.trim().split(/\s+/).map((v) => `http://www.wikidata.org/entity/${v.replace("wd:", "")}`));
        return json({ head: { vars: ["item", "prop", "val", "valLabel"] }, results: { bindings: details.filter((b) => wanted.has(b.item!.value)) } });
      }
      if (query.includes("wdt:P1874 ?nf") && query.includes("wikibase:sitelinks ?sl")) {
        // Listing rows: one per (item, Netflix id, type) of the recorded Netflix-listed items.
        const rows: Binding[] = [];
        const items = new Set(details.map((b) => b.item!.value));
        for (const item of items) {
          const mine = details.filter((b) => b.item!.value === item);
          const nfs = mine.filter((b) => b.prop?.value === "netflix").map((b) => b.val!.value);
          const types = mine.filter((b) => b.prop?.value === "type").map((b) => b.val!.value);
          const sl = mine.find((b) => b.prop?.value === "sitelinks")?.val?.value ?? "0";
          for (const nf of nfs) for (const t of types) rows.push({ item: { type: "uri", value: item }, nf: { type: "literal", value: nf }, type: { type: "uri", value: t }, sl: { type: "literal", value: sl } });
        }
        return json({ head: { vars: ["item", "nf", "type", "sl"] }, results: { bindings: rows } });
      }
      return json({ head: { vars: [] }, results: { bindings: [] } });
    }
    json({ error: "unknown path" }, 404);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}`, requests, close: () => new Promise((r) => server.close(() => r())) };
}
