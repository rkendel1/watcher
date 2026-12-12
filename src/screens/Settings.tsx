import { useState } from "react";
import { useAction, useMutation, useQuery, useSession } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { GENRES, MOODS } from "../../shared/genres";
import { PROVIDERS } from "../../shared/providers";
import { can } from "../../shared/rules";
import { Chip, dateText, toggle, useNotice } from "../ui";

export function Settings() {
  const { session, signOut, signInAsDevUser } = useSession();
  const perms = session?.permissions ?? [];
  const isAdmin = can(perms, "catalog.sync");
  return (
    <>
      <h1>Settings</h1>
      <section className="panel stack">
        <div className="spread">
          <span>
            Signed in as <b>{session?.principal?.displayName ?? session?.principal?.id}</b>
          </span>
          <button className="btn small" onClick={() => void signOut()}>
            Sign out
          </button>
        </div>
        {session && session.devUsers.length > 1 && (
          <div className="row small">
            <span className="faint">Development users:</span>
            {session.devUsers.map((u) => (
              <button key={u.id} className={`chip ${u.id === session.principal?.id ? "on" : ""}`} onClick={() => void signInAsDevUser(u.id)}>
                {u.id}
              </button>
            ))}
          </div>
        )}
        <a className="btn" href="#/import">
          Import Netflix history
        </a>
      </section>
      <Preferences />
      <Sources />
      {isAdmin && <Sync />}
      <section>
        <h2>Data and credits</h2>
        <p className="attrib">
          Catalog data from <a href="https://www.wikidata.org/">Wikidata</a> (CC0) and <a href="https://www.tvmaze.com/">TVmaze</a> (CC BY-SA; series details, posters
          and episode lists). When configured, movie and series details and streaming availability from <a href="https://www.themoviedb.org/">TMDB</a>, with
          availability provided by JustWatch. This product uses the TMDB API but is not endorsed or certified by TMDB. Watchwell is not affiliated with Netflix
          or any streaming service; “Watch on” buttons open the service's own pages.
        </p>
      </section>
    </>
  );
}

function Preferences() {
  const prefs = useQuery(api.prefs.get);
  const save = useMutation(api.prefs.set);
  const notice = useNotice();
  if (!prefs) return null;
  const set = (patch: Parameters<typeof save>[0]) => save(patch).catch(notice.fail);
  return (
    <section>
      <h2>What you like</h2>
      <div className="panel stack">
        <div className="small muted">Genres you enjoy (tap twice to avoid)</div>
        <div className="chips wrap">
          {GENRES.map((g) => {
            const liked = prefs.genres.includes(g);
            const disliked = prefs.dislikedGenres.includes(g);
            return (
              <Chip
                key={g}
                on={liked || disliked}
                neg={disliked}
                onClick={() =>
                  liked
                    ? set({ genres: prefs.genres.filter((x) => x !== g), dislikedGenres: [...prefs.dislikedGenres, g] })
                    : disliked
                      ? set({ dislikedGenres: prefs.dislikedGenres.filter((x) => x !== g) })
                      : set({ genres: [...prefs.genres, g] })
                }
              >
                {disliked ? `✕ ${g}` : g}
              </Chip>
            );
          })}
        </div>
        <div className="small muted">Moods you usually want</div>
        <div className="chips wrap">
          {MOODS.map((m) => (
            <Chip key={m} on={prefs.moods.includes(m)} onClick={() => set({ moods: toggle(prefs.moods, m) })}>
              {m}
            </Chip>
          ))}
        </div>
        <div className="small muted">Services you have</div>
        <div className="chips wrap">
          {PROVIDERS.map((p) => (
            <Chip key={p.id} on={prefs.providers.includes(p.id)} onClick={() => set({ providers: toggle(prefs.providers, p.id) })}>
              {p.name}
            </Chip>
          ))}
        </div>
        <p className="tiny faint" style={{ margin: 0 }}>
          Without TMDB, only Netflix listings are known (from Wikidata), so other services do not narrow recommendations yet.
        </p>
        <div className="small muted">Longest you usually want to watch</div>
        <div className="chips wrap">
          {[0, 45, 100, 130, 180].map((m) => (
            <Chip key={m} on={((prefs as { runtimeMax?: number }).runtimeMax ?? 0) === m} onClick={() => set({ runtimeMax: m })}>
              {m ? `${m} min` : "No limit"}
            </Chip>
          ))}
        </div>
        <div className="chips wrap">
          <Chip on={prefs.includeRewatch} onClick={() => set({ includeRewatch: !prefs.includeRewatch })}>
            Suggest rewatches
          </Chip>
          <Chip on={prefs.includeAbandoned} onClick={() => set({ includeAbandoned: !prefs.includeAbandoned })}>
            Suggest titles I stopped
          </Chip>
        </div>
      </div>
    </section>
  );
}

const SOURCE_LABEL: Record<string, string> = { wikidata: "Wikidata", tvmaze: "TVmaze", tmdb: "TMDB" };

function Sources() {
  const facets = useQuery(api.catalog.facets);
  const check = useAction(api.catalog.checkSources);
  const notice = useNotice();
  const status = new Map((facets?.sources ?? []).map((s) => [s.source, s]));
  return (
    <section>
      <h2>Catalog sources</h2>
      <div className="panel stack">
        {facets && (
          <div className="small">
            {facets.counts.total.toLocaleString()} titles: {facets.counts.movies.toLocaleString()} movies, {facets.counts.series.toLocaleString()} series.
          </div>
        )}
        <table className="simple">
          <tbody>
            {["wikidata", "tvmaze", "tmdb"].map((src) => {
              const s = status.get(src);
              return (
                <tr key={src}>
                  <td>
                    <b>{SOURCE_LABEL[src]}</b>
                  </td>
                  <td>
                    <span className={`label ${s?.state === "ok" ? "verified" : s ? "unconfirmed" : ""}`}>
                      {s?.state === "ok" ? "Working" : s?.state === "not_configured" ? "Not configured" : s?.state === "error" ? "Failing" : "Not checked"}
                    </span>
                    {s && <div className="tiny faint">{s.detail} · {dateText(s.checkedAt)}</div>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {status.get("tmdb")?.state !== "ok" && (
          <p className="tiny faint" style={{ margin: 0 }}>
            TMDB adds movie posters, ratings and per-region availability from JustWatch. An admin sets its key with <code>npx feltkit credential set tmdb</code>{" "}
            (production: the <code>FELTKIT_CREDENTIAL_TMDB</code> environment variable). The key is never stored in the app's data.
          </p>
        )}
        <button className="btn small" disabled={check.running} onClick={() => check.run().then(() => notice.say("Sources checked."), notice.fail)}>
          {check.running ? "Checking…" : "Check sources now"}
        </button>
      </div>
    </section>
  );
}

function Sync() {
  const runs = useQuery(api.sync.runs);
  const start = useAction(api.sync.start);
  const step = useAction(api.sync.step);
  const notice = useNotice();
  const [limit, setLimit] = useState(2000);
  const [running, setRunning] = useState<string | null>(null);
  const [stop, setStop] = useState(false);

  const drive = async (runId: string) => {
    setRunning(runId);
    setStop(false);
    try {
      for (;;) {
        const r = await step.run({ runId, size: 40 });
        if (r.done || (window as { __stopSync?: boolean }).__stopSync) break;
      }
    } catch (e) {
      notice.fail(e);
    } finally {
      (window as { __stopSync?: boolean }).__stopSync = false;
      setRunning(null);
    }
  };

  return (
    <section>
      <h2>Catalog sync (admin)</h2>
      <div className="panel stack">
        <p className="small muted" style={{ margin: 0 }}>
          Reads every title Wikidata records with a Netflix ID, best known first, and enriches series from TVmaze (and everything from TMDB when configured).
          About 4 titles a second; this page must stay open while it runs. The CLI does the same: <code>node --import tsx scripts/sync.ts</code>.
        </p>
        <div className="row">
          <select className="input" style={{ width: "auto" }} value={limit} onChange={(e) => setLimit(Number(e.target.value))}>
            {[500, 2000, 5000, 10000, 0].map((n) => (
              <option key={n} value={n}>
                {n ? `Top ${n.toLocaleString()}` : "All (about 31,500)"}
              </option>
            ))}
          </select>
          <button
            className="btn primary"
            disabled={!!running || start.running}
            onClick={() => start.run(limit ? { limit } : {}).then((r) => drive(r.runId), notice.fail)}
          >
            {start.running ? "Fetching the list…" : "Start sync"}
          </button>
          {running && (
            <button
              className="btn"
              disabled={stop}
              onClick={() => {
                (window as { __stopSync?: boolean }).__stopSync = true;
                setStop(true);
              }}
            >
              {stop ? "Stopping after this batch…" : "Stop"}
            </button>
          )}
        </div>
        {runs && runs.length > 0 && (
          <table className="simple">
            <tbody>
              {runs.map((r) => (
                <tr key={r.id}>
                  <td className="small">
                    {dateText(r.startedAt)}
                    <div className="tiny faint">
                      {r.processed.toLocaleString()} / {r.total.toLocaleString()} · {r.failed} not returned
                      {r.lastError ? ` · last error: ${r.lastError}` : ""}
                    </div>
                  </td>
                  <td>
                    {r.status === "done" ? (
                      <span className="label verified">Done</span>
                    ) : running === r.id ? (
                      <span className="label imported">Running</span>
                    ) : (
                      <button className="btn small" disabled={!!running} onClick={() => drive(r.id)}>
                        Resume
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
