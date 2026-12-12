/**
 * Run a catalog sync against a running Watchwell instance, as an operator.
 *
 *   node --import tsx scripts/sync.ts [--limit N] [--url http://localhost:3000] [--dev-user ada] [--resume <runId>]
 *
 * Development: signs in as a dev identity with the admin role. Production: set WATCHWELL_SESSION_TOKEN to an operator
 * session (`npx feltkit session create`). The same sync is available in the app under Settings → Catalog.
 */
import { createClient } from "@feltdb/feltkit/client";
import { api } from "../feltkit/_generated/api.js";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const url = arg("url") ?? "http://localhost:3000";
const limit = arg("limit") ? Number(arg("limit")) : undefined;
const token = process.env.WATCHWELL_SESSION_TOKEN;
const client = createClient({ url, ...(token ? { token } : {}) } as any);
if (!token) await client.signInAsDevUser(arg("dev-user") ?? "ada");

const t0 = Date.now();
let runId = arg("resume");
if (!runId) {
  const started = await client.action(api.sync.start, limit ? { limit } : {});
  runId = started.runId;
  console.log(`run ${runId}: ${started.total} of ${started.available} Netflix-listed titles queued (${Date.now() - t0} ms)`);
}
let done = false;
let failures = 0;
while (!done) {
  try {
    const r = await client.action(api.sync.step, { runId: runId!, size: 40 });
    done = r.done;
    console.log(`${r.processed}/${r.total} processed · ${((Date.now() - t0) / 1000).toFixed(0)} s`);
    failures = 0;
  } catch (e) {
    failures++;
    console.error(`step failed (${failures}): ${(e as Error).message}`);
    if (failures >= 5) throw e;
    await new Promise((r) => setTimeout(r, 5000 * failures));
  }
}
console.log(`done in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
process.exit(0);
