import { useState } from "react";
import { useMutation, useQuery } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { PRIORITIES } from "../../shared/domain";
import { provider } from "../../shared/providers";
import { Poster, PosterMarks, cardFacts, cardLine, dateText, titleHref, useNotice } from "../ui";

export function Watchlist() {
  const [kind, setKind] = useState<"movie" | "series" | "">("");
  const [sort, setSort] = useState<"priority" | "added">("priority");
  const items = useQuery(api.watchlist.list, { sort, ...(kind ? { kind } : {}) });
  const update = useMutation(api.watchlist.update);
  const remove = useMutation(api.watchlist.remove);
  const notice = useNotice();

  return (
    <>
      <h1>Watchlist</h1>
      <div className="row" style={{ marginBottom: 14 }}>
        <div className="seg" style={{ flex: 2 }}>
          {(["", "movie", "series"] as const).map((k) => (
            <button key={k} className={kind === k ? "on" : ""} onClick={() => setKind(k)}>
              {k === "" ? "All" : k === "movie" ? "Movies" : "Series"}
            </button>
          ))}
        </div>
        <div className="seg" style={{ flex: 1.4 }}>
          <button className={sort === "priority" ? "on" : ""} onClick={() => setSort("priority")}>
            Priority
          </button>
          <button className={sort === "added" ? "on" : ""} onClick={() => setSort("added")}>
            Newest
          </button>
        </div>
      </div>
      {!items ? (
        <p className="muted">Loading…</p>
      ) : !items.length ? (
        <div className="empty">Nothing saved yet. Tap “Watchlist” on any title to keep it here.</div>
      ) : (
        <div className="list">
          {items.map((it) => (
            <div key={it.card.id} className="item">
              <a href={titleHref(it.card.id)}>
                <Poster card={it.card}>
                  <PosterMarks card={it.card} />
                </Poster>
              </a>
              <div>
                <a href={titleHref(it.card.id)}>
                  <h4>{it.card.title}</h4>
                </a>
                <div className="small muted">{cardFacts(it.card)}</div>
                {it.card.state && it.card.state !== "not_started" && <div className="small">{cardLine(it.card)}</div>}
                <div className="row small" style={{ margin: "6px 0" }}>
                  {it.card.providers.map((p) => (
                    <span key={p} className="label" style={{ color: provider(p)?.color }}>
                      {provider(p)?.name ?? p}
                    </span>
                  ))}
                  {it.newlyAvailable.length > 0 && (
                    <span className="label verified">
                      Now on {it.newlyAvailable.map((p: string) => provider(p)?.name ?? p).join(", ")}
                    </span>
                  )}
                  {it.noLongerListed.length > 0 && (
                    <span className="label unconfirmed">
                      No longer listed on {it.noLongerListed.map((p: string) => provider(p)?.name ?? p).join(", ")}
                    </span>
                  )}
                </div>
                {it.notes && <div className="small muted">“{it.notes}”</div>}
                <div className="row" style={{ marginTop: 6 }}>
                  <select className="input" style={{ width: "auto", minHeight: 34, fontSize: 13 }} value={it.priority} onChange={(e) => update({ titleId: it.card.id, priority: e.target.value as (typeof PRIORITIES)[number] }).catch(notice.fail)}>
                    {PRIORITIES.map((p) => (
                      <option key={p} value={p}>
                        {p[0]!.toUpperCase() + p.slice(1)} priority
                      </option>
                    ))}
                  </select>
                  {(it.newlyAvailable.length > 0 || it.noLongerListed.length > 0) && (
                    <button className="btn small" onClick={() => update({ titleId: it.card.id, acknowledge: true }).catch(notice.fail)}>
                      Got it
                    </button>
                  )}
                  <button className="btn small ghost danger" onClick={() => remove({ titleId: it.card.id }).catch(notice.fail)}>
                    Remove
                  </button>
                </div>
                <div className="tiny faint" style={{ marginTop: 4 }}>
                  Saved {dateText(it.addedAt)}
                  {it.availabilityVerifiedAt ? ` · availability checked ${dateText(it.availabilityVerifiedAt)}` : ""}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
