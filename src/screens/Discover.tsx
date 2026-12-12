import { useEffect, useMemo, useState } from "react";
import { useFeltKit, useQuery } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import type { Card } from "../../feltkit/_cards";
import { Chip, TitleCard, toggle, useDebounced, useNotice } from "../ui";

type Filters = {
  kind?: "movie" | "series";
  genres: string[];
  genreMode: "any" | "all";
  moods: string[];
  yearFrom?: number;
  yearTo?: number;
  runtimeMax?: number;
  minSeasons?: number;
  minRating?: number;
  country?: string;
  language?: string;
  person?: string;
  contentRatings: string[];
  hideSeen: boolean;
  hideStarted: boolean;
  sort: "popular" | "newest";
};
const EMPTY: Filters = { genres: [], genreMode: "any", moods: [], contentRatings: [], hideSeen: false, hideStarted: false, sort: "popular" };
const KEY = "watchwell:discover";

/** The server's filter arguments from the screen's filters. */
function toArgs(f: Filters) {
  const exclude = [...(f.hideSeen ? ["completed", "abandoned", "not_interested"] : []), ...(f.hideStarted ? ["started"] : [])];
  return {
    sort: f.sort,
    ...(f.kind ? { kind: f.kind } : {}),
    ...(f.genres.length ? { genres: f.genres, genreMode: f.genreMode } : {}),
    ...(f.moods.length ? { moods: f.moods } : {}),
    ...(f.yearFrom ? { yearFrom: f.yearFrom } : {}),
    ...(f.yearTo ? { yearTo: f.yearTo } : {}),
    ...(f.runtimeMax ? { runtimeMax: f.runtimeMax } : {}),
    ...(f.minSeasons ? { minSeasons: f.minSeasons } : {}),
    ...(f.minRating ? { minRating: f.minRating } : {}),
    ...(f.country ? { country: f.country } : {}),
    ...(f.language ? { language: f.language } : {}),
    ...(f.person?.trim() ? { person: f.person.trim() } : {}),
    ...(f.contentRatings.length ? { contentRatings: f.contentRatings } : {}),
    ...(exclude.length ? { excludeStates: exclude } : {}),
  };
}

function summary(f: Filters): number {
  return (
    (f.kind ? 1 : 0) + f.genres.length + f.moods.length + (f.yearFrom || f.yearTo ? 1 : 0) + (f.runtimeMax ? 1 : 0) + (f.minSeasons ? 1 : 0) + (f.minRating ? 1 : 0) +
    (f.country ? 1 : 0) + (f.language ? 1 : 0) + (f.person ? 1 : 0) + f.contentRatings.length + (f.hideSeen ? 1 : 0) + (f.hideStarted ? 1 : 0)
  );
}

export function Discover() {
  const facets = useQuery(api.catalog.facets);
  const [f, setF] = useState<Filters>(() => {
    try {
      return { ...EMPTY, ...JSON.parse(sessionStorage.getItem(KEY) ?? "{}") };
    } catch {
      return EMPTY;
    }
  });
  const [open, setOpen] = useState(false);
  const set = (patch: Partial<Filters>) => setF((x) => ({ ...x, ...patch }));
  useEffect(() => sessionStorage.setItem(KEY, JSON.stringify(f)), [f]);
  const debounced = useDebounced(f, 300);
  const args = useMemo(() => toArgs(debounced), [debounced]);

  // First page is live (state changes show up on the cards); further pages are fetched on demand.
  const first = useQuery(api.catalog.discover, { ...args, limit: 36 });
  const client = useFeltKit();
  const notice = useNotice();
  const [more, setMore] = useState<{ items: Card[]; cursor?: string; loading: boolean }>({ items: [], loading: false });
  useEffect(() => setMore({ items: [], loading: false }), [args]);
  const cursor = more.items.length ? more.cursor : first?.nextCursor;
  const loadMore = async () => {
    if (!cursor) return;
    setMore((m) => ({ ...m, loading: true }));
    try {
      const page = await client.query(api.catalog.discover, { ...args, limit: 36, cursor });
      setMore((m) => ({ items: [...m.items, ...page.items], ...(page.nextCursor ? { cursor: page.nextCursor } : {}), loading: false }));
    } catch (e) {
      notice.fail(e);
      setMore((m) => ({ ...m, loading: false }));
    }
  };
  const items = first ? [...first.items, ...more.items] : undefined;
  const active = summary(f);

  return (
    <>
      <div className="spread">
        <h1>Discover</h1>
        <button className={`btn ${active ? "on" : ""}`} onClick={() => setOpen(true)}>
          Filters{active ? ` · ${active}` : ""}
        </button>
      </div>
      <div className="stack">
        <div className="seg">
          <button className={!f.kind ? "on" : ""} onClick={() => set({ kind: undefined })}>
            All
          </button>
          <button className={f.kind === "movie" ? "on" : ""} onClick={() => set({ kind: "movie" })}>
            Movies
          </button>
          <button className={f.kind === "series" ? "on" : ""} onClick={() => set({ kind: "series" })}>
            Series
          </button>
        </div>
        <div className="chips">
          {(facets?.genres ?? []).map((g) => (
            <Chip key={g} on={f.genres.includes(g)} onClick={() => set({ genres: toggle(f.genres, g) })}>
              {g}
            </Chip>
          ))}
        </div>
        <div className="row small muted">
          <Chip on={f.sort === "popular"} onClick={() => set({ sort: "popular" })}>
            Best known
          </Chip>
          <Chip on={f.sort === "newest"} onClick={() => set({ sort: "newest" })}>
            Newest
          </Chip>
          <Chip on={f.hideSeen} onClick={() => set({ hideSeen: !f.hideSeen })}>
            Hide watched
          </Chip>
          <Chip on={f.hideStarted} onClick={() => set({ hideStarted: !f.hideStarted })}>
            Hide started
          </Chip>
          {active > 0 && (
            <button className="btn ghost small" onClick={() => setF(EMPTY)}>
              Clear
            </button>
          )}
        </div>
      </div>

      <div style={{ marginTop: 14 }}>
        {!items ? (
          <div className="grid">{Array.from({ length: 9 }, (_, i) => <div key={i} className="poster" />)}</div>
        ) : items.length ? (
          <div className="grid">
            {items.map((c) => (
              <TitleCard key={c.id} card={c} />
            ))}
          </div>
        ) : (
          <div className="empty">
            No titles in the catalog match these filters.
            {facets && facets.counts.total < 2000 && ` The catalog holds ${facets.counts.total.toLocaleString()} titles so far; an admin can sync more in Settings.`}
          </div>
        )}
        {cursor && (
          <button className="btn block" style={{ marginTop: 16 }} disabled={more.loading} onClick={loadMore}>
            {more.loading ? "Loading…" : "More"}
          </button>
        )}
        {facets && (
          <p className="tiny faint">
            {facets.counts.total.toLocaleString()} titles in the catalog ({facets.counts.movies.toLocaleString()} movies, {facets.counts.series.toLocaleString()} series).
            Ratings, runtimes and seasons are filtered only where a source provided them.
          </p>
        )}
      </div>

      {open && (
        <>
          <div className="sheet-backdrop" onClick={() => setOpen(false)} />
          <div className="sheet" role="dialog" aria-label="Filters">
            <div className="spread">
              <h2 style={{ margin: 0 }}>Filters</h2>
              <button className="btn primary" onClick={() => setOpen(false)}>
                Done
              </button>
            </div>
            <h3>Genres</h3>
            <div className="seg" style={{ marginBottom: 8 }}>
              <button className={f.genreMode === "any" ? "on" : ""} onClick={() => set({ genreMode: "any" })}>
                Any of them
              </button>
              <button className={f.genreMode === "all" ? "on" : ""} onClick={() => set({ genreMode: "all" })}>
                All of them
              </button>
            </div>
            <div className="chips wrap">
              {(facets?.genres ?? []).map((g) => (
                <Chip key={g} on={f.genres.includes(g)} onClick={() => set({ genres: toggle(f.genres, g) })}>
                  {g}
                </Chip>
              ))}
            </div>
            <h3>Mood</h3>
            <div className="chips wrap">
              {(facets?.moods ?? []).map((m) => (
                <Chip key={m} on={f.moods.includes(m)} onClick={() => set({ moods: toggle(f.moods, m) })}>
                  {m}
                </Chip>
              ))}
            </div>
            <p className="tiny faint">Moods are derived from genres by fixed rules, not from reviews.</p>
            <h3>Released</h3>
            <div className="row">
              <input className="input" style={{ flex: 1 }} inputMode="numeric" placeholder="From year" value={f.yearFrom ?? ""} onChange={(e) => set({ yearFrom: Number(e.target.value) || undefined })} />
              <input className="input" style={{ flex: 1 }} inputMode="numeric" placeholder="To year" value={f.yearTo ?? ""} onChange={(e) => set({ yearTo: Number(e.target.value) || undefined })} />
            </div>
            <h3>Length and size</h3>
            <div className="chips wrap">
              {[30, 60, 100, 130].map((m) => (
                <Chip key={m} on={f.runtimeMax === m} onClick={() => set({ runtimeMax: f.runtimeMax === m ? undefined : m })}>
                  Under {m} min
                </Chip>
              ))}
              {[2, 3, 5].map((n) => (
                <Chip key={n} on={f.minSeasons === n} onClick={() => set({ minSeasons: f.minSeasons === n ? undefined : n, kind: "series" })}>
                  {n}+ seasons
                </Chip>
              ))}
            </div>
            <h3>Rating</h3>
            <div className="chips wrap">
              {[6, 7, 8].map((r) => (
                <Chip key={r} on={f.minRating === r} onClick={() => set({ minRating: f.minRating === r ? undefined : r })}>
                  {r}+ / 10
                </Chip>
              ))}
            </div>
            {facets && facets.contentRatings.length > 0 && (
              <>
                <h3>Content rating</h3>
                <div className="chips wrap">
                  {facets.contentRatings.map(({ value }) => (
                    <Chip key={value} on={f.contentRatings.includes(value)} onClick={() => set({ contentRatings: toggle(f.contentRatings, value) })}>
                      {value}
                    </Chip>
                  ))}
                </div>
              </>
            )}
            <h3>Country and language</h3>
            <div className="row">
              <select className="input" style={{ flex: 1 }} value={f.country ?? ""} onChange={(e) => set({ country: e.target.value || undefined })}>
                <option value="">Any country</option>
                {facets?.countries.map(({ value }) => (
                  <option key={value}>{value}</option>
                ))}
              </select>
              <select className="input" style={{ flex: 1 }} value={f.language ?? ""} onChange={(e) => set({ language: e.target.value || undefined })}>
                <option value="">Any language</option>
                {facets?.languages.map(({ value }) => (
                  <option key={value}>{value}</option>
                ))}
              </select>
            </div>
            <h3>Actor, director or creator</h3>
            <input className="input" placeholder="A name" value={f.person ?? ""} onChange={(e) => set({ person: e.target.value || undefined })} />
            <h3>Your history</h3>
            <div className="chips wrap">
              <Chip on={f.hideSeen} onClick={() => set({ hideSeen: !f.hideSeen })}>
                Hide watched and dismissed
              </Chip>
              <Chip on={f.hideStarted} onClick={() => set({ hideStarted: !f.hideStarted })}>
                Hide started
              </Chip>
            </div>
            <button className="btn block ghost" style={{ marginTop: 18 }} onClick={() => setF(EMPTY)}>
              Clear all filters
            </button>
          </div>
        </>
      )}
    </>
  );
}
