import { useEffect, useRef, useState } from "react";
import { useAction, useMutation, useQueryState } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { STATE_LABEL, progressLabel, type ViewingState } from "../../shared/domain";
import { provider } from "../../shared/providers";
import { BasisLabel, Poster, PosterMarks, Rail, dateText, formatRating, useNotice } from "../ui";

const STATE_BUTTONS: Array<[ViewingState, string]> = [
  ["in_progress", "Watching"],
  ["paused", "Paused"],
  ["completed", "Finished"],
  ["abandoned", "Stopped"],
  ["not_interested", "Not for me"],
];

const ID_LINKS: Record<string, (v: string) => string> = {
  wikidata: (v) => `https://www.wikidata.org/wiki/${v}`,
  imdb: (v) => `https://www.imdb.com/title/${v}/`,
  tvmaze: (v) => `https://www.tvmaze.com/shows/${v}`,
  tmdbMovie: (v) => `https://www.themoviedb.org/movie/${v}`,
  tmdbTv: (v) => `https://www.themoviedb.org/tv/${v}`,
  netflix: (v) => `https://www.netflix.com/title/${v}`,
};
const SOURCE_NAME: Record<string, string> = { wikidata: "Wikidata", tvmaze: "TVmaze", tmdb: "TMDB", derived: "Derived" };

export function TitlePage({ id }: { id: string }) {
  const { data: d, error } = useQueryState(api.catalog.title, { id });
  const setState = useMutation(api.library.setState);
  const update = useMutation(api.library.update);
  const setProgress = useMutation(api.library.setProgress);
  const removeEntry = useMutation(api.library.remove);
  const addSaved = useMutation(api.watchlist.add);
  const removeSaved = useMutation(api.watchlist.remove);
  const refresh = useAction(api.catalog.refresh);
  const notice = useNotice();
  const [launched, setLaunched] = useState(false);
  const [season, setSeason] = useState<number | undefined>();
  const [notes, setNotes] = useState<string | null>(null);

  // Series detail (episodes) is fetched from the source the first time a series is opened.
  const refreshed = useRef(false);
  useEffect(() => {
    if (!d || refreshed.current) return;
    const hasTvmaze = d.identifiers.some((i) => i.scheme === "tvmaze");
    if (d.title.kind === "series" && hasTvmaze && !d.seasons.length) {
      refreshed.current = true;
      void refresh.run({ id }).catch(() => {});
    }
  }, [d]);

  useEffect(() => {
    if (d && season === undefined) setSeason(d.progress?.season ?? d.seasons[0]?.season);
  }, [d]);

  if (error) return <div className="notice bad">{error.message}</div>;
  if (!d) return <p className="muted">Loading…</p>;

  const t = d.title;
  const card = d.card;
  const state = (d.library?.state ?? "not_started") as ViewingState;
  const fail = notice.fail;
  const primary = d.availability.find((a) => a.provider === "netflix") ?? d.availability[0];
  const started = state === "in_progress" || state === "paused";
  const where = progressLabel(d.progress);
  const eps = d.seasons.find((s) => s.season === season)?.episodes ?? [];
  const facts = [
    t.year,
    t.kind === "series" ? (t.seasons ? `${t.seasons} season${t.seasons === 1 ? "" : "s"}` : "Series") : t.runtimeMinutes ? `${t.runtimeMinutes} min` : "Film",
    t.contentRating,
    t.ratingValue !== undefined && t.ratingScale ? `★ ${formatRating(t)} (${t.ratingSource ?? "rating"})` : null,
  ].filter(Boolean);

  const markEpisode = (s: number, e: { number: number; name: string }) =>
    setProgress({ titleId: id, season: s, episode: e.number, episodeTitle: e.name }).then(() => notice.say(`Saved: S${s} · E${e.number}`), fail);

  return (
    <>
      <section className="hero">
        {(t.backdropUrl || t.posterUrl) && <div className="backdrop" style={{ backgroundImage: `url(${t.backdropUrl ?? t.posterUrl})` }} />}
        <div className="hero-inner">
          <Poster card={card}>
            <PosterMarks card={card} />
          </Poster>
          <div>
            <h1>{t.title}</h1>
            {t.originalTitle && <div className="small faint">{t.originalTitle}</div>}
            <div className="facts">
              {facts.map((f) => (
                <span key={String(f)}>{f}</span>
              ))}
            </div>
            <div className="facts" style={{ marginTop: 4 }}>
              {[...t.genres, ...t.moods.map((m) => `${m}*`)].slice(0, 6).join(" · ")}
            </div>
          </div>
        </div>

        <div className="actions">
          {primary?.launch ? (
            <a
              className={`btn big wide ${primary.provider === "netflix" ? "netflix" : "primary"}`}
              href={primary.launch.url}
              target="_blank"
              rel="noreferrer"
              onClick={() => setLaunched(true)}
            >
              {started ? `Continue${where ? ` ${where.split(" · ").slice(0, 2).join(" · ")}` : ""}` : "Watch"} on {primary.providerName}
            </a>
          ) : (
            <div className="notice wide small">No streaming listing is known for this title.</div>
          )}
          <button
            className={`btn ${card.onWatchlist ? "on" : ""}`}
            onClick={() => (card.onWatchlist ? removeSaved({ titleId: id }) : addSaved({ titleId: id })).catch(fail)}
          >
            {card.onWatchlist ? "★ On watchlist" : "☆ Watchlist"}
          </button>
          <button className={`btn ${state === "completed" ? "on" : ""}`} disabled={state === "completed"} onClick={() => setState({ titleId: id, state: "completed" }).catch(fail)}>
            {state === "completed" ? "✓ Watched" : "Mark watched"}
          </button>
        </div>
        {primary?.launch && (
          <p className="tiny faint" style={{ marginBottom: 0 }}>
            {primary.launch.kind === "direct" ? `Opens ${primary.providerName}'s page for this title.` : `Opens a ${primary.providerName} search; no direct link is known.`}{" "}
            {primary.providerName} resumes from its own record of your progress; it does not let other apps choose the episode or position.
          </p>
        )}
        {launched && state === "not_started" && (
          <div className="notice info small row" style={{ marginTop: 10 }}>
            Started watching?
            <button className="btn small" onClick={() => setState({ titleId: id, state: "in_progress" }).then(() => setLaunched(false), fail)}>
              Mark as watching
            </button>
          </div>
        )}
      </section>

      {t.description && <p className="muted">{t.description}</p>}

      <section className="panel stack">
        <div className="spread">
          <b>
            {STATE_LABEL[state]}
            {d.library?.rewatch ? " (rewatch)" : ""}
          </b>
          <BasisLabel basis={d.library?.basis} />
        </div>
        {where && (
          <div className="small">
            You are at <b>{where}</b>
            {d.progress?.episodeTitle ? ` — “${d.progress.episodeTitle}”` : ""} <BasisLabel basis={d.progress?.basis} />
          </div>
        )}
        <div className="states">
          {STATE_BUTTONS.map(([s, label]) => (
            <button key={s} className={`chip ${state === s ? "on" : ""}`} onClick={() => setState({ titleId: id, state: s }).catch(fail)}>
              {label}
            </button>
          ))}
          {state !== "not_started" && (
            <button className="chip" onClick={() => setState({ titleId: id, state: "not_started" }).catch(fail)}>
              Reset
            </button>
          )}
        </div>

        {t.kind === "movie" ? (
          <MovieProgress key={d.progress?.percent ?? -1} percent={d.progress?.percent} runtime={t.runtimeMinutes} onSave={(percent) => setProgress({ titleId: id, percent }).then(() => notice.say(`Saved: ${percent}%`), fail)} />
        ) : (
          !d.seasons.length && (
            <SeriesProgress
              key={`${d.progress?.season}-${d.progress?.episode}`}
              season={d.progress?.season}
              episode={d.progress?.episode}
              seasons={t.seasons}
              onSave={(s, e) => setProgress({ titleId: id, season: s, episode: e }).then(() => notice.say(`Saved: S${s} · E${e}`), fail)}
            />
          )
        )}

        <div>
          <div className="small muted" style={{ marginBottom: 6 }}>
            Your rating
          </div>
          <div className="stars">
            {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
              <button
                key={n}
                className={d.library?.rating && n <= d.library.rating ? "on" : ""}
                aria-label={`${n} out of 10`}
                onClick={() => (d.library?.rating === n ? update({ titleId: id, clear: ["rating"] }) : update({ titleId: id, rating: n })).catch(fail)}
              >
                {n}
              </button>
            ))}
          </div>
        </div>
        <div className="row">
          <button className={`btn small ${d.library?.liked === "like" ? "on" : ""}`} onClick={() => (d.library?.liked === "like" ? update({ titleId: id, clear: ["liked"] }) : update({ titleId: id, liked: "like" })).catch(fail)}>
            👍 More like this
          </button>
          <button className={`btn small ${d.library?.liked === "dislike" ? "on" : ""}`} onClick={() => (d.library?.liked === "dislike" ? update({ titleId: id, clear: ["liked"] }) : update({ titleId: id, liked: "dislike" })).catch(fail)}>
            👎 Less like this
          </button>
        </div>
        <label className="field">
          Notes
          <textarea
            className="input"
            value={notes ?? d.library?.notes ?? ""}
            onChange={(e) => setNotes(e.target.value)}
            onBlur={() => {
              if (notes === null || notes === (d.library?.notes ?? "")) return;
              (notes.trim() ? update({ titleId: id, notes }) : update({ titleId: id, clear: ["notes"] })).then(() => setNotes(null), fail);
            }}
          />
        </label>
      </section>

      {d.seasons.length > 0 && (
        <section>
          <h2>Episodes</h2>
          <div className="chips" style={{ marginBottom: 10 }}>
            {d.seasons.map((s) => (
              <button key={s.season} className={`chip ${season === s.season ? "on" : ""}`} onClick={() => setSeason(s.season)}>
                Season {s.season}
              </button>
            ))}
          </div>
          <div className="episodes">
            {eps.map((e) => {
              const p = d.progress;
              const here = p?.season === season && p?.episode === e.number;
              const seen = state === "completed" || (p?.season !== undefined && p.episode !== undefined && (season! < p.season || (season === p.season && e.number < p.episode)));
              return (
                <div key={e.number} className={`ep ${seen ? "seen" : ""} ${here ? "here" : ""}`}>
                  <span className="n">E{e.number}</span>
                  <span>
                    {e.name}
                    <span className="tiny faint">
                      {e.airdate ? ` · ${dateText(e.airdate)}` : ""}
                      {e.runtime ? ` · ${e.runtime} min` : ""}
                    </span>
                  </span>
                  <button className={`btn small ${here ? "on" : "ghost"}`} onClick={() => markEpisode(season!, e)} aria-label={`I'm on season ${season} episode ${e.number}`}>
                    {here ? "Here" : "I'm here"}
                  </button>
                </div>
              );
            })}
          </div>
          <p className="tiny faint">Episode list from TVmaze. “I'm here” records the episode you are on.</p>
        </section>
      )}

      <section>
        <h2>Where to watch</h2>
        {d.availability.length ? (
          <div className="list">
            {d.availability.map((a) => (
              <div key={a.id} className="panel small stack" style={{ gap: 6 }}>
                <div className="spread">
                  <b style={{ color: a.color }}>{a.providerName}</b>
                  <span className={`label ${a.basis === "tmdb-justwatch" ? "verified" : "unconfirmed"}`}>
                    {a.basis === "tmdb-justwatch" ? `Verified ${a.region} · ${a.type}` : "Listed · not verified for your region"}
                  </span>
                </div>
                <div className="faint">{a.basisText}</div>
                <div className="faint">Recorded {dateText(a.verifiedAt)}</div>
              </div>
            ))}
          </div>
        ) : (
          <div className="empty small">No source has recorded where this streams. Connect TMDB (Settings) for per-region availability.</div>
        )}
      </section>

      <section>
        <h2>About</h2>
        <dl className="kv">
          {t.directors.length > 0 && (
            <>
              <dt>Directed by</dt>
              <dd>{t.directors.join(", ")}</dd>
            </>
          )}
          {t.creators.length > 0 && (
            <>
              <dt>Created by</dt>
              <dd>{t.creators.join(", ")}</dd>
            </>
          )}
          {t.cast.length > 0 && (
            <>
              <dt>Cast</dt>
              <dd>{t.cast.slice(0, 12).join(", ")}</dd>
            </>
          )}
          {t.countries.length > 0 && (
            <>
              <dt>Country</dt>
              <dd>{t.countries.join(", ")}</dd>
            </>
          )}
          {t.languages.length > 0 && (
            <>
              <dt>Language</dt>
              <dd>{t.languages.join(", ")}</dd>
            </>
          )}
          {t.releaseDate && (
            <>
              <dt>Released</dt>
              <dd>{dateText(t.releaseDate)}</dd>
            </>
          )}
          {t.subgenres.length > 0 && (
            <>
              <dt>Genres (source)</dt>
              <dd>{t.subgenres.slice(0, 8).join(", ")}</dd>
            </>
          )}
          <dt>Sources</dt>
          <dd>
            {d.identifiers.map((i, n) => (
              <span key={i.scheme + i.value}>
                {n > 0 && " · "}
                {ID_LINKS[i.scheme] ? (
                  <a href={ID_LINKS[i.scheme]!(i.value)} target="_blank" rel="noreferrer" style={{ textDecoration: "underline" }}>
                    {i.scheme} {i.value}
                  </a>
                ) : (
                  `${i.scheme} ${i.value}`
                )}
              </span>
            ))}
          </dd>
        </dl>
        <details style={{ marginTop: 10 }}>
          <summary className="small muted">Where each detail came from</summary>
          <dl className="kv" style={{ marginTop: 8 }}>
            {Object.entries(t.provenance as Record<string, string>).map(([field, src]) => (
              <span key={field} style={{ display: "contents" }}>
                <dt>{field}</dt>
                <dd>{SOURCE_NAME[src] ?? src}</dd>
              </span>
            ))}
            <dt>moods*</dt>
            <dd>Derived from genres by fixed rules</dd>
          </dl>
        </details>
        <div className="row" style={{ marginTop: 10 }}>
          <button className="btn small" disabled={refresh.running} onClick={() => refresh.run({ id }).then((r) => notice.say(`Refreshed from ${r.sources.join(", ") || "no source"}${r.episodes ? `; ${r.episodes} episodes` : ""}.`), fail)}>
            {refresh.running ? "Refreshing…" : "Refresh from sources"}
          </button>
        </div>
      </section>

      {d.history.length > 0 && (
        <section>
          <h2>
            Your viewing history <span className="count">{d.history.length}</span>
          </h2>
          <table className="simple">
            <tbody>
              {d.history.map((h) => (
                <tr key={h.id}>
                  <td className="faint" style={{ whiteSpace: "nowrap" }}>
                    {dateText(h.watchedOn)}
                  </td>
                  <td>
                    {h.rawTitle ?? (h.episodeTitle ? `S${h.season ?? "?"} · ${h.episodeTitle}` : "Watched")}
                    <div className="tiny faint">{h.source === "netflix-import" ? `Netflix history${h.profile ? ` (${h.profile})` : ""}` : "You recorded this"}</div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {d.library && (
        <section>
          <h2>Corrections</h2>
          <div className="row">
            <button className="btn small danger" onClick={() => confirm("Remove this title from your library? Its imported history stays.") && removeEntry({ titleId: id }).catch(fail)}>
              Remove from library
            </button>
            {d.history.length > 0 && (
              <button
                className="btn small danger"
                onClick={() => confirm("Remove this title and all its viewing history? This cannot be undone.") && removeEntry({ titleId: id, includeHistory: true }).catch(fail)}
              >
                Remove with history
              </button>
            )}
          </div>
          <p className="tiny faint">If an import matched the wrong title, fix the match from the import's review page instead: its history moves to the right title.</p>
        </section>
      )}

      <Rail title="Related" cards={d.related} />
    </>
  );
}

function MovieProgress({ percent, runtime, onSave }: { percent?: number; runtime?: number; onSave(p: number): void }) {
  const [p, setP] = useState(percent ?? 0);
  return (
    <div className="stack" style={{ gap: 4 }}>
      <div className="spread small">
        <span className="muted">How far in</span>
        <b>
          {p}%{runtime ? ` · ${Math.round(runtime * (1 - p / 100))} min left` : ""}
        </b>
      </div>
      <div className="row" style={{ flexWrap: "nowrap" }}>
        <input type="range" min={0} max={100} step={5} value={p} onChange={(e) => setP(Number(e.target.value))} aria-label="Percent watched" />
        <button className="btn small" disabled={p === (percent ?? 0)} onClick={() => onSave(p)}>
          Save
        </button>
      </div>
    </div>
  );
}

function SeriesProgress({ season, episode, seasons, onSave }: { season?: number; episode?: number; seasons?: number; onSave(s: number, e: number): void }) {
  const [s, setS] = useState(season ?? 1);
  const [e, setE] = useState(episode ?? 1);
  return (
    <div className="row small">
      <span className="muted">I'm on</span>
      <label>
        S{" "}
        <input className="input" style={{ width: 64, display: "inline-block" }} type="number" min={1} max={seasons ?? 99} value={s} onChange={(x) => setS(Number(x.target.value) || 1)} />
      </label>
      <label>
        E <input className="input" style={{ width: 64, display: "inline-block" }} type="number" min={1} value={e} onChange={(x) => setE(Number(x.target.value) || 1)} />
      </label>
      <button className="btn small" onClick={() => onSave(s, e)}>
        Save
      </button>
      <span className="tiny faint">No episode list from a source yet; enter numbers.</span>
    </div>
  );
}
