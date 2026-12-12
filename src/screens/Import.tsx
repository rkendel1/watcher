import { useState } from "react";
import { useAction, useMutation, useQuery } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { Poster, cardFacts, dateText, go, titleHref, useNotice } from "../ui";

export function ImportPage({ importId }: { importId?: string }) {
  return importId ? <Review importId={importId} /> : <Upload />;
}

function Upload() {
  const imports = useQuery(api.imports.list);
  const create = useMutation(api.imports.create);
  const notice = useNotice();
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<{ fileName: string; text: string; profiles: string[] } | null>(null);

  const submit = async (fileName: string, text: string, profile?: string) => {
    setBusy(true);
    try {
      const r = await create({ fileName, text, ...(profile ? { profile } : {}) });
      setPending(null);
      go(`import/${r.importId}`);
    } catch (e) {
      const err = e as { code?: string; details?: { profiles?: string[] } };
      if (err.code === "FAILED_PRECONDITION" && err.details?.profiles) setPending({ fileName, text, profiles: err.details.profiles });
      else notice.fail(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <h1>Import Netflix history</h1>
      <div className="panel stack">
        <p className="small muted" style={{ margin: 0 }}>
          Netflix lets you download your own history. Either file works:
        </p>
        <ol className="small muted" style={{ margin: 0, paddingLeft: 18, lineHeight: 1.6 }}>
          <li>
            <b>Viewing activity</b> on netflix.com → Account → Profiles → your profile → Viewing activity → “Download all” (a <code>NetflixViewingHistory.csv</code> with
            title and date).
          </li>
          <li>
            <b>Your personal information</b> (Account → Security &amp; privacy → Download your personal information) — the <code>ViewingActivity.csv</code> inside has
            durations and where you stopped, which lets Watchwell tell a finished movie from a started one.
          </li>
        </ol>
        <label className="btn primary big" style={{ opacity: busy ? 0.6 : 1 }}>
          {busy ? "Reading…" : "Choose CSV file"}
          <input
            type="file"
            accept=".csv,text/csv"
            hidden
            disabled={busy}
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) await submit(file.name, await file.text());
            }}
          />
        </label>
        <p className="tiny faint" style={{ margin: 0 }}>
          The file is read into your private library only. You review every match before anything changes, importing the same file twice adds nothing twice,
          and a title is marked finished only when the file shows you reached the end.
        </p>
      </div>

      {pending && (
        <div className="panel stack" style={{ marginTop: 12 }}>
          <b>This file has several Netflix profiles. Which one is yours?</b>
          <div className="row">
            {pending.profiles.map((p) => (
              <button key={p} className="btn" disabled={busy} onClick={() => submit(pending.fileName, pending.text, p)}>
                {p}
              </button>
            ))}
          </div>
        </div>
      )}

      {imports && imports.length > 0 && (
        <section>
          <h2>Earlier imports</h2>
          <div className="list">
            {imports.map((i) => (
              <a key={i.id} className="panel spread" href={`#/import/${i.id}`}>
                <span>
                  <b>{i.fileName}</b>
                  <div className="tiny faint">
                    {dateText(i.createdAt)} · {i.rows} rows{i.profile ? ` · ${i.profile}` : ""}
                  </div>
                </span>
                <span className={`label ${i.status === "committed" ? "verified" : "unconfirmed"}`}>{i.status === "committed" ? "Saved" : "Needs review"}</span>
              </a>
            ))}
          </div>
        </section>
      )}
    </>
  );
}

const STATUS_TEXT = {
  ambiguous: ["Choose the right title", "unconfirmed"],
  unmatched: ["Not found in the catalog", "unconfirmed"],
  matched: ["Matched", "imported"],
  confirmed: ["You chose", "manual"],
  skipped: ["Skipped", ""],
} as const;

function Review({ importId }: { importId: string }) {
  const data = useQuery(api.imports.get, { importId });
  const choose = useMutation(api.imports.choose);
  const commit = useMutation(api.imports.commit);
  const resolve = useAction(api.imports.resolve);
  const notice = useNotice();
  const [show, setShow] = useState<"review" | "all">("review");
  const [busy, setBusy] = useState(false);
  if (!data) return <p className="muted">Loading…</p>;
  const imp = data.import;
  if (!imp) return <div className="notice bad">That import no longer exists.</div>;
  const count = (s: string) => data.groups.filter((g) => g.status === s).length;
  const needs = count("ambiguous") + count("unmatched");
  const groups = show === "review" ? data.groups.filter((g) => g.status === "ambiguous" || g.status === "unmatched") : data.groups;
  const committed = imp.status === "committed";

  return (
    <>
      <a className="small muted" href="#/import">
        ← Imports
      </a>
      <h1 style={{ marginTop: 8 }}>{imp.fileName}</h1>
      <div className="panel stack">
        <div className="row small">
          <span>{imp.rows} viewings</span>·<span>{data.groups.length} titles</span>·<span>{count("matched") + count("confirmed")} matched</span>·
          <span>{count("ambiguous")} to choose</span>·<span>{count("unmatched")} not found</span>
          {count("skipped") > 0 && <>· <span>{count("skipped")} skipped</span></>}
        </div>
        <div className="tiny faint">
          {imp.format === "viewing-activity" ? "Viewing-activity file (durations and stop points included)" : "Viewing-history file (titles and dates only)"}
          {imp.profile ? ` · profile ${imp.profile}` : ""}
          {imp.skipped ? ` · ${imp.skipped} rows skipped (trailers, previews or unreadable)` : ""}
        </div>
        {imp.dateOrder && (
          <div className={`notice small ${imp.dateOrderProven ? "info" : "warn"}`}>
            Dates read as {imp.dateOrder === "MDY" ? "month/day/year" : "day/month/year"}
            {imp.dateOrderProven ? ", which the file itself proves (it has a date that only reads one way)." : ". The file does not prove which order it uses; this follows your Netflix region's usual format."}
          </div>
        )}
        <div className="row">
          {!committed && (
            <button
              className="btn primary"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  const r = await commit({ importId });
                  notice.say(`Saved ${r.events} viewings for ${r.titles} titles${r.duplicates ? ` (${r.duplicates} already imported)` : ""}.`);
                } catch (e) {
                  notice.fail(e);
                } finally {
                  setBusy(false);
                }
              }}
            >
              Save {count("matched") + count("confirmed")} matched titles
            </button>
          )}
          {count("unmatched") > 0 && (
            <button
              className="btn"
              disabled={resolve.running}
              onClick={() =>
                resolve.run({ importId, max: 25 }).then(
                  (r) => notice.say(`Looked up ${r.searched} titles at the sources: ${r.changed} now have candidates.${r.failures.length ? ` ${r.failures.length} lookups failed.` : ""}`),
                  notice.fail,
                )
              }
            >
              {resolve.running ? "Looking up…" : "Look up the ones not found"}
            </button>
          )}
        </div>
        {committed ? (
          <p className="tiny faint" style={{ margin: 0 }}>
            Saved {dateText(imp.committedAt)}. You can still fix any match: the viewings move to the title you choose. {needs > 0 && `${needs} titles still need a decision and are not in your library yet.`}
          </p>
        ) : (
          <p className="tiny faint" style={{ margin: 0 }}>
            Saving adds matched titles to your library as imported. Series become “Watching” at the last episode in the file; movies are “Finished” only when the
            file shows you reached the end, otherwise they wait for you to confirm.
          </p>
        )}
      </div>

      <div className="seg" style={{ margin: "14px 0" }}>
        <button className={show === "review" ? "on" : ""} onClick={() => setShow("review")}>
          Needs a decision ({needs})
        </button>
        <button className={show === "all" ? "on" : ""} onClick={() => setShow("all")}>
          Everything ({data.groups.length})
        </button>
      </div>

      {!groups.length && <div className="empty">Nothing needs a decision.</div>}
      <div className="list">
        {groups.map((g) => {
          const [label, tone] = STATUS_TEXT[g.status];
          const chosen = g.titleId ? g.candidates.find((c) => c.id === g.titleId) : undefined;
          return (
            <div key={g.id} className="panel stack" style={{ gap: 8 }}>
              <div className="spread">
                <b>{g.name}</b>
                <span className={`label ${tone}`}>{label}</span>
              </div>
              <div className="tiny faint">
                {g.episodic ? "Series" : "Single title"} · {g.rowCount} viewing{g.rowCount === 1 ? "" : "s"} · {dateText(g.firstWatched)}
                {g.lastWatched !== g.firstWatched ? ` – ${dateText(g.lastWatched)}` : ""}
                {g.names.length > 1 ? ` · also searched as ${g.names.slice(1).join(", ")}` : ""}
              </div>
              <div className="tiny faint">Last rows: {g.sample.join(" · ")}</div>
              {g.status === "matched" || g.status === "confirmed" ? (
                chosen && (
                  <div className="row small">
                    →{" "}
                    <a href={titleHref(chosen.id)} style={{ textDecoration: "underline" }}>
                      {chosen.card.title} ({cardFacts(chosen.card)})
                    </a>
                  </div>
                )
              ) : null}
              {(g.status !== "matched" && g.status !== "confirmed") || g.candidates.length > 1 ? (
                <div className="stack" style={{ gap: 6 }}>
                  {g.candidates.map((c) => (
                    <div key={c.id} className={`candidate ${c.excluded ? "excluded" : ""}`}>
                      <Poster card={c.card} />
                      <div className="small">
                        <b>{c.card.title}</b> <span className="muted">{cardFacts(c.card)}</span>
                        {c.card.netflixListed && <span className="label" style={{ marginLeft: 6 }}>Netflix-listed</span>}
                        {g.suggested === c.id && <span className="label verified" style={{ marginLeft: 6 }}>Suggested</span>}
                        <div className="tiny faint">
                          {[c.countries.join(", "), c.description].filter(Boolean).join(" · ")}
                        </div>
                        <div className="tiny faint">{c.excluded ?? c.reasons.join(" · ")}</div>
                      </div>
                      <button className={`btn small ${g.titleId === c.id ? "on" : ""}`} disabled={g.titleId === c.id} onClick={() => choose({ groupId: g.id, titleId: c.id }).catch(notice.fail)}>
                        {g.titleId === c.id ? "Chosen" : "This one"}
                      </button>
                    </div>
                  ))}
                  {!g.candidates.length && <div className="small muted">No candidates in the catalog. “Look up the ones not found” asks the sources.</div>}
                </div>
              ) : null}
              {g.status !== "skipped" && (
                <button className="btn small ghost" style={{ justifySelf: "start" }} onClick={() => choose({ groupId: g.id, skip: true }).catch(notice.fail)}>
                  Skip — don't import this
                </button>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}
