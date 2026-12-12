import { useState } from "react";
import { useMutation, useQuery } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { STATE_LABEL, VIEWING_STATES, progressLabel, type ViewingState } from "../../shared/domain";
import { BasisLabel, Poster, PosterMarks, cardFacts, dateText, titleHref, useNotice, useRoute } from "../ui";

const SHOWN: Array<ViewingState | "all" | "unconfirmed"> = ["all", "in_progress", "paused", "completed", "unconfirmed", "abandoned", "not_interested"];

export function Library() {
  const route = useRoute();
  const [filter, setFilter] = useState<(typeof SHOWN)[number]>((route[1] as never) ?? "all");
  const [kind, setKind] = useState<"movie" | "series" | "">("");
  const args = filter === "all" ? {} : filter === "unconfirmed" ? { basis: "unconfirmed" } : { states: [filter] };
  const data = useQuery(api.library.list, args);
  const setState = useMutation(api.library.setState);
  const notice = useNotice();
  const total = data ? Object.values(data.counts).reduce((a, b) => a + b, 0) : 0;
  const items = data?.items.filter((i) => !kind || i.card.kind === kind);

  return (
    <>
      <div className="spread">
        <h1>My Library</h1>
        <a className="btn" href="#/import">
          Import
        </a>
      </div>
      <div className="chips">
        {SHOWN.map((s) => (
          <button key={s} className={`chip ${filter === s ? "on" : ""}`} onClick={() => setFilter(s)}>
            {s === "all" ? `All ${total || ""}` : s === "unconfirmed" ? "To confirm" : `${STATE_LABEL[s]} ${data?.counts[s] ?? ""}`}
          </button>
        ))}
      </div>
      <div className="seg" style={{ margin: "10px 0 14px" }}>
        {(["", "movie", "series"] as const).map((k) => (
          <button key={k} className={kind === k ? "on" : ""} onClick={() => setKind(k)}>
            {k === "" ? "Everything" : k === "movie" ? "Movies" : "Series"}
          </button>
        ))}
      </div>
      {filter === "unconfirmed" && (
        <div className="notice warn" style={{ marginBottom: 12 }}>
          These appear in your Netflix history, but the file does not say whether you finished them. Mark each one so recommendations and “Continue watching” are
          right.
        </div>
      )}
      {!items ? (
        <p className="muted">Loading…</p>
      ) : !items.length ? (
        <div className="empty">
          {total ? "Nothing here with this filter." : "Your library is empty. Open any title to track it, or import your Netflix history."}
        </div>
      ) : (
        <div className="list">
          {items.map(({ card, entry }) => (
            <div key={card.id} className="item">
              <a href={titleHref(card.id)}>
                <Poster card={card}>
                  <PosterMarks card={card} />
                </Poster>
              </a>
              <div>
                <a href={titleHref(card.id)}>
                  <h4>{card.title}</h4>
                </a>
                <div className="small muted">{cardFacts(card)}</div>
                <div className="row small" style={{ margin: "6px 0" }}>
                  <b>{entry.basis === "unconfirmed" ? "Seen — finished?" : STATE_LABEL[entry.state as ViewingState]}</b>
                  {card.progress && <span className="muted">{progressLabel(card.progress)}</span>}
                  <BasisLabel basis={entry.basis} />
                  {entry.rewatch && <span className="label">Rewatch</span>}
                </div>
                <div className="tiny faint">
                  {entry.completedAt ? `Finished ${dateText(entry.completedAt)}` : entry.startedAt ? `Started ${dateText(entry.startedAt)}` : `Added ${dateText(entry.addedAt)}`}
                  {entry.rating ? ` · You rated ${entry.rating}/10` : ""}
                </div>
                {entry.basis === "unconfirmed" && (
                  <div className="row" style={{ marginTop: 8 }}>
                    {(["completed", "in_progress", "abandoned"] as const).map((s) => (
                      <button key={s} className="btn small" onClick={() => setState({ titleId: card.id, state: s }).catch(notice.fail)}>
                        {s === "completed" ? "Finished it" : s === "in_progress" ? "Still watching" : "Stopped"}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      <p className="tiny faint">States: {VIEWING_STATES.map((s) => STATE_LABEL[s]).join(", ")}. Every entry says whether you set it or it came from an import.</p>
    </>
  );
}
