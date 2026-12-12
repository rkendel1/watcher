/**
 * The HTTP transport catalog adapters use, and the source endpoints.
 *
 * Default: FeltKit's `ctx.fetch` — the application's egress policy (address checks, bounded bodies, recorded hops).
 * `ctx.fetch` connects directly and ignores HTTP(S)_PROXY (FeltKit SECURITY.md, "Not covered"), so a host whose only
 * way out is a proxy cannot use it. For such hosts the operator sets WATCHWELL_EGRESS=proxy: requests then use Node's
 * fetch (which honors HTTPS_PROXY with NODE_USE_ENV_PROXY=1), restricted to the fixed source origins below — never a
 * caller-supplied URL.
 */
import type { ActionCtx } from "@feltdb/feltkit";
import type { HttpPort } from "./_sources.js";

export const SOURCES = {
  sparql: process.env.WATCHWELL_WIKIDATA_SPARQL_URL ?? "https://query.wikidata.org/sparql",
  tvmaze: process.env.WATCHWELL_TVMAZE_URL ?? "https://api.tvmaze.com",
};

const ALLOWED = new Set(Object.values(SOURCES).map((u) => new URL(u).origin));

export function httpPort(ctx: ActionCtx): HttpPort {
  if (process.env.WATCHWELL_EGRESS === "proxy") {
    return async (url, init) => {
      if (!ALLOWED.has(new URL(url).origin)) throw new Error(`Refused: ${new URL(url).origin} is not a catalog source.`);
      return fetch(url, { headers: init?.headers ?? {}, signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(45_000)]) });
    };
  }
  return (url, init) => ctx.fetch(url, { ...(init?.headers ? { headers: init.headers } : {}), timeoutMs: 45_000 });
}
