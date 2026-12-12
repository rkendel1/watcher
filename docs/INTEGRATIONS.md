# Catalog and provider integrations: what was evaluated, what is used, and the limits

Watchwell shows only data a real source returned. Nothing in the catalog, its availability, ratings or anyone's
progress is invented. When a fact is unknown the app says so (a typographic poster instead of artwork, "not verified for
your region" instead of an availability claim, "not confirmed" instead of a guessed finished state).

## Sources in use

| Source | Used for | Access | Licence and attribution | Limits |
|---|---|---|---|---|
| **Wikidata** (SPARQL, `query.wikidata.org`) | The catalog's backbone: every title with a **Netflix ID (P1874)**, its type, genres, cast, directors, creators, countries, languages, dates, runtime, seasons, content rating, and cross-identifiers (IMDb P345, TMDB P4947/P4983, TVmaze P8600). Live lookups for titles not yet synced. | Keyless. Requires an identifying `User-Agent` (Node's default is refused with 403); set in `feltkit/_sources.ts`. | CC0: no attribution required (credited in Settings anyway). | Shared public service: about 60 s of query time per minute per client. The full Netflix listing (≈31,500 titles: ≈26,300 movies, ≈5,200 series) is one 3–4 s query; details go 40 titles per query. |
| **TVmaze** (`api.tvmaze.com`) | Series: poster, summary, rating, network, seasons, cast and crew, and the **episode list** used for progress ("I'm on S2·E5"). | Keyless. | Data **CC BY-SA 4.0**: attribution to TVmaze required (Settings → Data and credits). | 20 calls per 10 s per IP. `/lookup` answers with redirects, which FeltKit integrations refuse, so shows are fetched by TVmaze id from Wikidata (P8600) or by search. |
| **TMDB** (`api.themoviedb.org`) — *built, off until a key is set* | Movie and series posters, backdrops, ratings, runtimes, and **per-region streaming availability ("watch providers"), which TMDB sources from JustWatch**. | API key in FeltKit credential custody: `npx feltkit credential set tmdb` (development), `FELTKIT_CREDENTIAL_TMDB` (production). Called through `app.integration("tmdb")` with `credential-ref:tmdb`; the key never enters app data, code or logs. | TMDB terms: "This product uses the TMDB API but is not endorsed or certified by TMDB" (in Settings). Watch-provider data must credit **JustWatch** (in Settings). Non-commercial use is free; commercial use needs a TMDB licence. | TMDB rate limits are generous (~50 req/s). The normalizer is tested against a sample written from TMDB's documented schema, **not a live response** (no key was available while building). |

## Sources evaluated and not used

| Option | Why not |
|---|---|
| **JustWatch API directly** | No public API. JustWatch licenses its data to partners; the sanctioned path for an app like this is TMDB's watch-provider endpoint, which carries JustWatch data with attribution. Scraping JustWatch's site is against its terms and was not done. |
| **Netflix API** | Netflix closed its public API in 2014. Reading a person's Netflix account (viewing history, progress) programmatically would need their Netflix credentials or session cookies and an unofficial API. **Not done**: Watchwell never asks for or stores Netflix credentials. History comes from the CSV that Netflix itself lets people download. |
| **Netflix "unofficial" catalog sites / scrapers (uNoGS and similar)** | Rely on scraping Netflix; terms and reliability unacceptable. |
| **IMDb datasets** | Non-commercial licence, no availability, no posters; Wikidata already carries IMDb ids for cross-reference. |
| **OMDb** | Key required, IMDb-derived, no availability. Adds little over Wikidata + TVmaze + TMDB. |
| **`@appport/search`** | Evaluated because it was suggested. It is a resource-discovery service (agents, MCP servers, APIs and docs, indexed in its own FeltDB), not a media-catalog search engine, so it is not used for titles. Watchwell's catalog search is FeltDB's own full-text index plus exact normalized-title indexes. A sensible later use: publish Watchwell's AppPort capabilities (`catalog.search`, `catalog.tonight`, `library.setprogress`, …) so agents can discover them. |

## What "available on Netflix" means here

There are two availability bases, and every availability record says which one it is (`availability.basis`):

- **`wikidata-netflix-id`**: Wikidata records a Netflix title id, so Netflix had a page for the title. The "Watch on
  Netflix" button opens `https://www.netflix.com/title/<id>` directly. It is **not** proof the title streams in your
  country today, and the app says so on the title page ("Listed · not verified for your region").
- **`tmdb-justwatch`** (when TMDB is configured): TMDB/JustWatch say the title streams on a provider in a region (`US` by
  default, `feltkit/_enrich.ts REGION`), with the time it was checked. Shown as "Verified US · flatrate".

Other providers (Prime Video, Hulu, Disney+, Max, Apple TV+, Paramount+, Peacock) are defined in
`shared/providers.ts` with their TMDB provider ids and open a search on the provider's site. They get availability only
from TMDB; without a key, only Netflix listings are known.

## Progress and resume: the hard limit

No streaming service lets a third-party app read your playback position or start playback at a position. Watchwell
therefore:

- keeps **its own** progress record per person and title (episode for series, percent for movies), set by the person
  or derived from a Netflix CSV import, always labelled with how it is known;
- opens the provider's title page; the provider resumes from **its own** record of your progress.

`progressSync: false` is declared for every provider in `shared/providers.ts`, so no screen claims otherwise.

## Netflix history import: what the CSV can and cannot tell

- **`NetflixViewingHistory.csv`** (Account → Viewing activity → Download all): title and date only. Series episodes
  are grouped into one show; a movie row says it was *played*, not *finished*, so imported movies stay
  **"In your history; not confirmed"** until the person says otherwise. Date order (M/D vs D/M) is detected from the file
  and the app says whether the file proved it.
- **`ViewingActivity.csv`** (from "Download your personal information"): adds duration, bookmark (where playback stopped)
  and profile. A movie whose bookmark reaches ≥90% of its known runtime is marked finished as **inferred**; otherwise the
  percent is recorded as inferred progress. Trailers and previews are skipped. A multi-profile file asks which profile.
- Matching is by normalized title against the catalog, preferring Netflix-listed titles of the right kind and excluding
  titles released after the first viewing. Several plausible titles (remakes, US vs UK *The Office*) are put to the
  person with countries and descriptions, never auto-picked. Netflix qualifiers like "(U.S.)" are also tried without the
  qualifier, and such a match also goes to review unless a year qualifier agrees with the title's year.
- Each row is stored with its raw title and raw date (provenance). Re-importing the same file adds nothing twice
  (`viewingEvents` unique on person + row hash). Matches can be corrected after saving; the history moves to the right
  title.
