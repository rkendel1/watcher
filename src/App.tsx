import { useEffect, useRef } from "react";
import { FeltKitAuthStyles, SignIn, useConnectionState, useFeltKit, useSession } from "@feltdb/feltkit/react";
import { NoticeProvider, useNotice, useRoute } from "./ui";
import { Home } from "./screens/Home";
import { Discover } from "./screens/Discover";
import { Library } from "./screens/Library";
import { Watchlist } from "./screens/Watchlist";
import { Search } from "./screens/Search";
import { TitlePage } from "./screens/Title";
import { ImportPage } from "./screens/Import";
import { Settings } from "./screens/Settings";

const TABS = [
  ["home", "Home", "⌂"],
  ["discover", "Discover", "✦"],
  ["library", "Library", "▤"],
  ["watchlist", "Watchlist", "★"],
  ["search", "Search", "⌕"],
] as const;

export function App() {
  return (
    <NoticeProvider>
      <Shell />
    </NoticeProvider>
  );
}

function Shell() {
  const { session, signInAsDevUser } = useSession();
  const live = useConnectionState();
  const route = useRoute();
  const notice = useNotice();
  const client = useFeltKit();
  const principal = session?.principal ?? null;

  // In development, sign in as the first dev user so the app works on first load.
  const tried = useRef(false);
  useEffect(() => {
    if (session && !principal && session.devUsers.length && !tried.current) {
      tried.current = true;
      void signInAsDevUser(session.devUsers[0]!.id);
    }
  }, [session, principal, signInAsDevUser]);

  // Links back into the app: password reset, e-mail verification.
  useEffect(() => {
    void client.handleRedirect().then((r) => {
      if (r?.kind === "error" || r?.kind === "verify-failed") notice.fail(new Error(r.message));
    });
  }, [client]);

  const tab = route[0] ?? "home";
  return (
    <div className="shell">
      <header className="topbar">
        <a className="brand" href="#/home">
          <span>
            Watch<b>well</b>
          </span>
          {session && !session.environment.production && <span className="env">{session.environment.name}</span>}
        </a>
        <div className="topbar-right">
          <span className={`live-dot ${live ? "on" : ""}`} title={live ? "Live: changes appear immediately" : "Connecting…"} />
          {principal && (
            <a className="iconbtn" href="#/settings" aria-label="Settings and import">
              ⚙
            </a>
          )}
        </div>
      </header>

      {!session ? (
        <main>
          <p className="muted">Connecting…</p>
        </main>
      ) : !principal ? (
        <main>
          <FeltKitAuthStyles />
          <SignIn brand={{ name: "Watchwell" }} title="Sign in to your library" />
        </main>
      ) : (
        <main>
          {tab === "home" && <Home />}
          {tab === "discover" && <Discover />}
          {tab === "library" && <Library />}
          {tab === "watchlist" && <Watchlist />}
          {tab === "search" && <Search />}
          {tab === "title" && route[1] && <TitlePage key={route[1]} id={route[1]} />}
          {tab === "import" && <ImportPage importId={route[1]} />}
          {tab === "settings" && <Settings />}
        </main>
      )}

      <nav className="tabbar" aria-label="Sections">
        {TABS.map(([id, label, ico]) => (
          <a key={id} href={`#/${id}`} className={tab === id ? "on" : ""} aria-current={tab === id ? "page" : undefined}>
            <span className="ico" aria-hidden>
              {ico}
            </span>
            {label}
          </a>
        ))}
      </nav>
    </div>
  );
}
