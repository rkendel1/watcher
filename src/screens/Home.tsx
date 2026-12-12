import { useState } from "react";
import { useQuery } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { MOODS } from "../../shared/genres";
import { Chip, Poster, PosterMarks, Rail, cardFacts, titleHref, toggle } from "../ui";

const RUNTIMES = [
  [0, "Any length"],
  [45, "Under 45 min"],
  [100, "Under 100 min"],
  [130, "Under 2h 10"],
] as const;

export function Home() {
  const overview = useQuery(api.home.overview);
  const [kind, setKind] = useState<"movie" | "series" | undefined>();
  const [moods, setMoods] = useState<string[]>([]);
  const [runtimeMax, setRuntimeMax] = useState(0);
  const [includeStarted, setIncludeStarted] = useState(false);
  const tonight = useQuery(api.home.tonight, {
    ...(kind ? { kind } : {}),
    ...(moods.length ? { moods } : {}),
    ...(runtimeMax ? { runtimeMax } : {}),
    includeStarted,
    count: 6,
  });

  return (
    <>
      <section>
        <h1>Tonight</h1>
        <div className="stack">
          <div className="chips">
            <Chip on={!kind} onClick={() => setKind(undefined)}>
              Anything
            </Chip>
            <Chip on={kind === "movie"} onClick={() => setKind(kind === "movie" ? undefined : "movie")}>
              A movie
            </Chip>
            <Chip on={kind === "series"} onClick={() => setKind(kind === "series" ? undefined : "series")}>
              A series
            </Chip>
            {RUNTIMES.slice(1).map(([m, label]) => (
              <Chip key={m} on={runtimeMax === m} onClick={() => setRuntimeMax(runtimeMax === m ? 0 : m)}>
                {label}
              </Chip>
            ))}
            <Chip on={includeStarted} onClick={() => setIncludeStarted(!includeStarted)}>
              Include started
            </Chip>
          </div>
          <div className="chips">
            {MOODS.map((m) => (
              <Chip key={m} on={moods.includes(m)} onClick={() => setMoods(toggle(moods, m))}>
                {m}
              </Chip>
            ))}
          </div>
        </div>
        <div className="picks" style={{ marginTop: 12 }}>
          {!tonight
            ? Array.from({ length: 4 }, (_, i) => <div key={i} className="pick" style={{ height: 160 }} />)
            : tonight.items.map((c) => (
                <a key={c.id} className="pick" href={titleHref(c.id)}>
                  <Poster card={c}>
                    <PosterMarks card={c} />
                  </Poster>
                  <div>
                    <h4>{c.title}</h4>
                    <div className="small muted">{cardFacts(c)}</div>
                    <div className="small faint">{c.genres.slice(0, 3).join(" · ")}</div>
                    {c.reasons && (
                      <ul>
                        {c.reasons.map((r) => (
                          <li key={r}>{r}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                </a>
              ))}
        </div>
        {tonight && !tonight.items.length && (
          <div className="empty">
            Nothing in the catalog fits all of that. Loosen a filter
            {tonight.considered < 50 ? ", or sync the catalog in Settings — it holds only " + tonight.considered + " titles." : "."}
          </div>
        )}
        {tonight && tonight.items.length > 0 && <p className="tiny faint">Picked from {tonight.considered.toLocaleString()} titles by fixed rules: your ratings, likes, watchlist, preferences and what you have already seen. No AI.</p>}
      </section>

      <Rail title="Continue watching" cards={overview?.continueWatching} />
      <Rail title="Pick up where you left off" cards={overview?.pickUp} />
      <Rail title="Recently added to your watchlist" cards={overview?.recentlySaved} more={<a className="small muted" href="#/watchlist">All</a>} />
      {overview && overview.unconfirmedCount > 0 && (
        <Rail
          title="From your Netflix history — finished?"
          cards={overview.unconfirmed}
          more={<a className="small muted" href="#/library/unconfirmed">{overview.unconfirmedCount} to confirm</a>}
        />
      )}
      {overview && overview.libraryCount === 0 && (
        <section>
          <h2>Start your library</h2>
          <div className="panel stack">
            <p className="muted" style={{ margin: 0 }}>
              Bring in your Netflix viewing history to see what you started and never finished. You review every match before anything is saved, and nothing
              is marked finished unless your history shows it.
            </p>
            <a className="btn primary" href="#/import">
              Import Netflix history
            </a>
          </div>
        </section>
      )}
    </>
  );
}
