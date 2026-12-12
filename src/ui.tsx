/**
 * Shared pieces of the web app: routing, cards, posters, labels. Every card shows the person's own state on it
 * (watched, in progress, saved), so no screen has to open a title to know where they are with it.
 */
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import type { Card } from "../feltkit/_cards";
import { STATE_LABEL, progressLabel, type ViewingState } from "../shared/domain";
import { hash } from "../shared/text";
import { describe } from "../shared/rules";

// ── Routing: the hash is the route, so every screen and title has a link and Back works. ──────────────────────
export function useRoute(): string[] {
  const read = () => (location.hash.replace(/^#\/?/, "") || "home").split("/").map(decodeURIComponent);
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => {
      setRoute(read());
      window.scrollTo(0, 0);
    };
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return route;
}
export const go = (path: string) => (location.hash = `#/${path}`);
export const titleHref = (id: string) => `#/title/${encodeURIComponent(id)}`;

// ── Notices: one place to report what happened, including failures, in words. ─────────────────────────────────
type Notice = { tone: "info" | "bad"; text: string } | null;
const NoticeCtx = createContext<{ say(text: string): void; fail(e: unknown): void }>({ say() {}, fail() {} });
export function NoticeProvider({ children }: { children: ReactNode }) {
  const [notice, setNotice] = useState<Notice>(null);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(t);
  }, [notice]);
  return (
    <NoticeCtx.Provider value={{ say: (text) => setNotice({ tone: "info", text }), fail: (e) => setNotice({ tone: "bad", text: describe(e) }) }}>
      {children}
      {notice && (
        <div className={`notice toast ${notice.tone}`} role="status" onClick={() => setNotice(null)}>
          {notice.text}
        </div>
      )}
    </NoticeCtx.Provider>
  );
}
export const useNotice = () => useContext(NoticeCtx);

// ── Posters ───────────────────────────────────────────────────────────────────────────────────────────────────
/** Real artwork when a source provided it; otherwise a typographic poster. Never a stock or invented image. */
export function Poster({ card, children }: { card: Pick<Card, "title" | "year" | "kind" | "posterUrl">; children?: ReactNode }) {
  const [broken, setBroken] = useState(false);
  const h = parseInt(hash(card.title), 16);
  const hue = h % 360;
  const bg = `linear-gradient(160deg, hsl(${hue} 45% 26%), hsl(${(hue + 40) % 360} 55% 10%))`;
  return (
    <div className="poster">
      {card.posterUrl && !broken ? (
        <img src={card.posterUrl} alt="" loading="lazy" onError={() => setBroken(true)} />
      ) : (
        <div className="type" style={{ background: bg, fontSize: card.title.length > 28 ? 14 : card.title.length > 14 ? 17 : 21 }}>
          {card.title}
          <small>
            {card.kind === "series" ? "Series" : "Film"}
            {card.year ? ` · ${card.year}` : ""}
          </small>
        </div>
      )}
      {children}
    </div>
  );
}

const STATE_BADGE: Partial<Record<ViewingState, [string, string]>> = {
  completed: ["watched", "Watched"],
  in_progress: ["progress", "Watching"],
  paused: ["paused", "Paused"],
  abandoned: ["dim", "Stopped"],
  not_interested: ["dim", "Not for me"],
};

/** The state, progress and save markers over a poster. */
export function PosterMarks({ card }: { card: Card }) {
  const st = card.state ? STATE_BADGE[card.state as ViewingState] : undefined;
  const pct = card.progress?.percent;
  return (
    <>
      <div className="badges">
        <span>{st ? <span className={`badge ${st[0]}`}>{card.stateBasis === "unconfirmed" ? "Seen?" : st[1]}</span> : card.netflixListed ? <span className="badge n" title="Has a Netflix title page (Wikidata)">N</span> : null}</span>
        {card.onWatchlist && <span className="badge saved" title="On your watchlist">★</span>}
      </div>
      {pct !== undefined && (
        <div className="bar" aria-label={`${Math.round(pct)}% watched`}>
          <i style={{ width: `${Math.min(100, pct)}%` }} />
        </div>
      )}
    </>
  );
}

export function cardFacts(card: Card): string {
  const bits: string[] = [];
  if (card.year) bits.push(String(card.year));
  if (card.kind === "series") bits.push(card.seasons ? `${card.seasons} season${card.seasons === 1 ? "" : "s"}` : "Series");
  else if (card.runtimeMinutes) bits.push(`${card.runtimeMinutes} min`);
  if (card.ratingValue !== undefined && card.ratingScale) bits.push(`★ ${formatRating(card)}`);
  return bits.join(" · ");
}
export function formatRating(card: Pick<Card, "ratingValue" | "ratingScale">): string {
  if (card.ratingValue === undefined || !card.ratingScale) return "";
  return `${((card.ratingValue / card.ratingScale) * 10).toFixed(1)}`;
}

/** What the card says under the poster: where the person is with it, else the basic facts. */
export function cardLine(card: Card): string {
  if (card.progress && (card.state === "in_progress" || card.state === "paused")) {
    const p = progressLabel(card.progress);
    if (p) return p;
  }
  if (card.state && card.state !== "not_started") return STATE_LABEL[card.state as ViewingState] ?? card.state;
  return cardFacts(card);
}

export function TitleCard({ card, line }: { card: Card; line?: string }) {
  return (
    <a className="card" href={titleHref(card.id)}>
      <Poster card={card}>
        <PosterMarks card={card} />
      </Poster>
      <div className="meta">
        <b>{card.title}</b>
        {line ?? cardLine(card)}
      </div>
    </a>
  );
}

export function Rail({ title, cards, empty, more }: { title: string; cards: Card[] | undefined; empty?: ReactNode; more?: ReactNode }) {
  if (cards && !cards.length && !empty) return null;
  return (
    <section>
      <h2 className="spread">
        <span>
          {title} {cards && cards.length > 0 && <span className="count">{cards.length}</span>}
        </span>
        {more}
      </h2>
      {!cards ? (
        <div className="rail">{Array.from({ length: 4 }, (_, i) => <div key={i} className="poster" />)}</div>
      ) : cards.length ? (
        <div className="rail">
          {cards.map((c) => (
            <TitleCard key={c.id} card={c} />
          ))}
        </div>
      ) : (
        <div className="empty small">{empty}</div>
      )}
    </section>
  );
}

/** How a piece of personal information is known: the person said so, an import said so, or it was inferred. */
export const BASIS_TEXT: Record<string, string> = {
  manual: "You set this",
  imported: "From your Netflix history",
  inferred: "Inferred from your Netflix history",
  unconfirmed: "In your Netflix history; not confirmed",
};
export function BasisLabel({ basis }: { basis: string | undefined | null }) {
  if (!basis) return null;
  return <span className={`label ${basis}`}>{BASIS_TEXT[basis] ?? basis}</span>;
}

export function Chip({ on, onClick, children, neg }: { on: boolean; onClick(): void; children: ReactNode; neg?: boolean }) {
  return (
    <button type="button" className={`chip ${on ? "on" : ""} ${neg ? "neg" : ""}`} aria-pressed={on} onClick={onClick}>
      {children}
    </button>
  );
}

export function toggle<T>(list: readonly T[], v: T): T[] {
  return list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
}

export function dateText(ms: number | string | null | undefined): string {
  if (ms === null || ms === undefined) return "";
  const d = typeof ms === "number" ? new Date(ms) : new Date(`${ms}T12:00:00`);
  return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

/** Debounced value. */
export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}
