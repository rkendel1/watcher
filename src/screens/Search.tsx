import { useEffect, useRef, useState } from "react";
import { useAction, useQuery } from "@feltdb/feltkit/react";
import { api } from "../../feltkit/_generated/api";
import { TitleCard, useDebounced, useNotice } from "../ui";

/**
 * Search the local catalog as you type (titles, original titles, people). When it has few answers, look the text up
 * at the sources once: whatever they return is added to the catalog, and the live query shows it.
 */
export function Search() {
  const [text, setText] = useState(() => sessionStorage.getItem("watchwell:q") ?? "");
  const q = useDebounced(text.trim(), 250);
  useEffect(() => sessionStorage.setItem("watchwell:q", text), [text]);
  const results = useQuery(api.catalog.search, q.length ? { text: q, limit: 48 } : "skip");
  const lookup = useAction(api.catalog.lookup);
  const notice = useNotice();
  const looked = useRef(new Set<string>());
  const [lastLookup, setLastLookup] = useState<{ q: string; added: number; failures: string[] } | null>(null);

  const runLookup = async (term: string) => {
    looked.current.add(term.toLowerCase());
    try {
      const r = await lookup.run({ text: term });
      setLastLookup({ q: term, added: r.titleIds.length, failures: r.failures });
    } catch (e) {
      notice.fail(e);
    }
  };

  // Few local results after the person paused typing: ask the sources once for this text.
  const slow = useDebounced(q, 900);
  useEffect(() => {
    if (slow.length < 3 || !results || slow !== q || results.items.length >= 4 || looked.current.has(slow.toLowerCase()) || lookup.running) return;
    void runLookup(slow);
  }, [slow, results]);

  return (
    <>
      <h1>Search</h1>
      <div className="searchbox">
        <input className="input" type="search" autoFocus placeholder="Titles, actors, directors" value={text} onChange={(e) => setText(e.target.value)} enterKeyHint="search" />
      </div>
      {!q ? (
        <p className="muted small">Search the catalog by title (any language it is known by), or by an actor, director or creator.</p>
      ) : !results ? (
        <p className="muted">Searching…</p>
      ) : (
        <>
          {results.items.length ? (
            <div className="grid">
              {results.items.map((c) => (
                <TitleCard key={c.id} card={c} />
              ))}
            </div>
          ) : (
            !lookup.running && <div className="empty">Nothing in the catalog matches “{q}”.</div>
          )}
          <div className="row small muted" style={{ marginTop: 16 }}>
            {lookup.running ? (
              <span>Looking up “{q}” on Wikidata and TVmaze…</span>
            ) : (
              <>
                {lastLookup?.q === q && (
                  <span>
                    The sources returned {lastLookup.added} title{lastLookup.added === 1 ? "" : "s"} for “{q}”.
                    {lastLookup.failures.length > 0 && ` Some sources did not answer: ${lastLookup.failures.join("; ")}`}
                  </span>
                )}
                <button className="btn small" onClick={() => runLookup(q)}>
                  Search the sources for “{q}”
                </button>
              </>
            )}
          </div>
        </>
      )}
    </>
  );
}
