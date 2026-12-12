# Watchwell

Universal streaming discovery: decide what to watch tonight, see what you started and never finished, and keep one
library of what you have watched that does not belong to any streaming service. Netflix first, behind a provider
abstraction. Web (phone-first) and an Amazon Fire TV app over the same backend, catalog and personal state.

Built with [FeltKit](docs/FELTKIT.md) (`npm create feltkit@latest`): functions and collections in `feltkit/`, state in
FeltDB, the web app in `src/`, the TV app in `native/`, shared rules in `shared/`.

**Principles it holds to:** real catalog data only (Wikidata, TVmaze, TMDB when configured); nothing fabricated
(no invented availability, ratings or progress); every personal fact says how it is known (set by you, imported,
inferred, or not confirmed); recommendations are deterministic rules, no model involved.

- [Setup](#setup) · [Fire TV](#fire-tv) · [Deploy](#deploy) · [Architecture](#architecture) · [Status: implemented, not implemented, blocked](#status)
- [Integrations and their limits](docs/INTEGRATIONS.md) · [FeltKit reference](docs/FELTKIT.md)

## Setup

Needs Node 24+ (FeltKit asks for 26; 24 works with a warning).

```bash
npm install
```

```bash
npx feltkit skills install
```

```bash
npm run dev
```

The app is at <http://localhost:3000>. In development you are signed in as **Ada** (`member` + `admin`); **Grace** is a
second `member` to check that libraries are private (switch in Settings).

**Fill the catalog.** An empty catalog still answers searches (live lookups at Wikidata and TVmaze), but browsing and
recommendations need a sync. With the dev server running, either use Settings → Catalog sync, or:

```bash
node --import tsx scripts/sync.ts --limit 2000
```

That reads every title Wikidata lists with a Netflix ID (≈31,500), best known first, and stores the top 2,000 with
details; series get TVmaze posters, ratings and seasons. About 4–5 titles a second; `--resume <runId>` continues a run,
and running it again is safe (ingest is idempotent by identifier). Leave out `--limit` for everything (≈2 hours).

**Optional: TMDB** (movie posters, ratings, per-region streaming availability from JustWatch). Get a key at
themoviedb.org, then store it in FeltKit's credential custody (prompted, never an argument or a file):

```bash
npx feltkit credential set tmdb
```

Settings → Catalog sources → *Check sources now* confirms it. Synced titles pick TMDB data up on their next sync or
"Refresh from sources".

**Behind an egress proxy** (sandboxes, some corporate networks): FeltKit's `ctx.fetch` does not use `HTTPS_PROXY`. Run
the dev server with `WATCHWELL_EGRESS=proxy NODE_USE_ENV_PROXY=1 npm run dev`; the keyless sources then use Node's
fetch through the proxy, limited to their fixed origins (`feltkit/_http.ts`).

**Import your Netflix history.** Settings → Import (or Library → Import), with either CSV Netflix lets you download
(see [what each file can tell](docs/INTEGRATIONS.md#netflix-history-import-what-the-csv-can-and-cannot-tell)).

**Tests.**

```bash
npm test
```

28 tests: domain rules (CSV parsing, title grouping, matching, state transitions, progress, filters, recommendations),
the source adapters against recorded real Wikidata and TVmaze responses (`scripts/record-fixtures.ts` re-records them),
and the backend's data flows against a FeltDB test instance with a loopback replay of those sources (catalog sync,
search and duplicate identity, provider availability, state and progress, watchlist, import with ambiguous matching
and corrections, recommendations, ownership between two people, durability across a restart).

```bash
npm run typecheck
```

## Fire TV

The TV app (`native/App.tsx`) is React Native, built by FeltKit's Expo host. It uses the same functions, generated
`api` and `shared/` rules as the web app, against the same instance, so the library, progress and watchlist are the
same everywhere. It is a 10-foot UI: everything is reachable with the remote's D-pad, the focused item has a ring and a
spotlight with its details and reasons, Select acts, Back goes back. On a title: Watch/Continue on Netflix, watchlist,
watched, state, and "the episode I'm on".

```bash
ANDROID_HOME=/path/to/android-sdk node scripts/build-firetv.mjs --compile
```

`scripts/build-firetv.mjs` runs `feltkit build android` (generate, install, typecheck, Hermes bundle), adds
`native/plugins/with-fire-tv.js` to the generated Expo project, runs `expo prebuild`, **checks the generated
`AndroidManifest.xml`** for every TV declaration, and with `--compile` builds the APK with Gradle. The TV declarations:
`LEANBACK_LAUNCHER` on the main activity, `android.software.leanback` and `android.hardware.touchscreen` as not required,
the 320×180 launcher banner (`android:banner`), landscape. FeltKit's `native.json` has no way to add these, which is
why the plugin is applied by the script; always build the TV app through it.

Android SDK needs: platform `android-37.0`, build-tools `37.0.0`, NDK `27.1.12297006` (the versions React Native in
FeltKit's pinned Expo set asks for), and **a JDK 17 installed** — React Native's Gradle plugin builds with a Java 17
toolchain; without one Gradle tries to download it from foojay.io. Gradle also needs `repo.reactnative.dev` (React
Native's Android libraries), Maven Central, Google's Maven and the Gradle Plugin Portal. The first build takes several
minutes; the debug APK is about 140 MB (all four CPU architectures).

Installing on a Fire TV (Settings → My Fire TV → Developer options → ADB debugging on; About → Network for the address):

```bash
adb connect <fire-tv-ip>:5555
```

```bash
adb install -r .feltkit/native/android/app/build/outputs/apk/debug/app-debug.apk
```

A **debug** APK loads its JavaScript from Metro on your computer and talks to `localhost:3000`; forward both to the TV:

```bash
adb reverse tcp:8081 tcp:8081
```

```bash
adb reverse tcp:3000 tcp:3000
```

and run `npx expo start` in `.feltkit/native` next to `npm run dev`. A **release** APK embeds the JavaScript and needs a
deployed https instance: `node scripts/build-firetv.mjs --compile --release --instance https://watchwell.example.com`.
Both are signed with the debug key: fine for sideloading onto your own device, not for the Amazon Appstore.

The app then appears in Fire TV's *Your Apps* row (the leanback launcher entry). See [Status](#status) for what has and
has not been verified on a device.

## Deploy

One instance serves the web app, the TV app and the AppPort capabilities. The general procedure (targets, state,
recovery) is in [docs/FELTKIT.md → Deploying](docs/FELTKIT.md#deploying). For Watchwell specifically:

```bash
npx feltkit readiness --env production
```

```bash
npm run deploy
```

- Set `FELTKIT_CREDENTIAL_TMDB` in production if you use TMDB. Nothing else is secret.
- Accounts: built-in email + password (`auth.accounts`, new accounts get `member`). Give yourself `admin` to run syncs.
- After the first start, sync the catalog once (Settings → Catalog sync as an admin, or `scripts/sync.ts` with
  `WATCHWELL_SESSION_TOKEN` and `--url`).
- Optional environment: `TMDB_API_URL`, `WATCHWELL_WIKIDATA_SPARQL_URL`, `WATCHWELL_TVMAZE_URL` (point sources
  elsewhere, used by the tests), `WATCHWELL_EGRESS=proxy`.

## Architecture

```
shared/     pure rules, used by backend, web and TV: Netflix CSV parsing, title normalization, matching, viewing-state
            transitions, progress, genres/moods, filters, the recommender, the provider registry
feltkit/    app.ts (roles, collections, the TMDB integration) and functions:
            catalog.ts   discover (filters), search, title detail, facets; lookup/refresh actions (sources → ingest)
            library.ts   viewing state, progress, rating/likes/notes, corrections
            watchlist.ts add/update/remove/list, with availability changes since saving
            imports.ts   Netflix CSV → review → commit; corrections after commit
            home.ts      continue watching, pick up, recently saved; Tonight (deterministic recommendations)
            sync.ts      catalog sync runs as a durable queue in FeltDB (resumable)
            prefs.ts     what a person likes, services they have
            _sources.ts  Wikidata, TVmaze, TMDB normalizers + merge with per-field provenance
            _ingest.ts   identity by identifiers (Wikidata/IMDb/TMDB/TVmaze/Netflix ids): one title per real title
src/        web app (React): Home, Discover, Library, Watchlist, Search, title page, import review, Settings
native/     Fire TV app (React Native) + the TV config plugin and banner
```

**State and ownership.** All state is in FeltDB. Catalog collections (`titles`, `identifiers`, `sourceRecords` with
the raw payload of every source response used, `availability` with basis and time, `episodes`) are shared and written
only by internal functions. Personal collections (`library`, `progress`, `viewingEvents`, `watchlist`, `preferences`,
`imports`, `importGroups`) carry `userId`; every query filters by the caller, and functions that take an id of a
personal record declare `owner` so FeltKit refuses other people's. Roles: `member` (catalog read/lookup, own library,
watchlist, imports, preferences), `admin` (catalog sync, credentials, configuration), `agent` (catalog read).

**Identity.** A title is identified by its external ids; a second source record with a shared id joins the same title
(re-merged from all its source records, each field's source recorded in `titles.provenance`). Searching or syncing the
same title twice never makes a duplicate (tested).

**Capabilities for agents (AppPort).** `catalog.search`, `catalog.discover`, `catalog.tonight`, `library.setstate`,
`library.setprogress`, `watchlist.add`, with schemas, under the caller's own permissions.

**Recommendations.** `shared/catalog.ts recommend()`: candidates are the best-known titles plus the person's own;
finished, abandoned, dismissed and started titles are excluded unless asked; scoring combines genre affinity from
ratings/likes/history, preferred moods and genres, watchlist, source rating, notability, recency and provider; at most
two picks per primary genre; every pick lists its reasons. AI is not used anywhere; a model could later re-rank or
explain, but is not needed for the product to work.

## Status

### Implemented and verified

Verified by tests (`npm test`) and by driving the running app in a phone-sized browser (Playwright, iPhone 13
viewport) against a live sync of 1,500 Netflix-listed titles:

- Catalog from Wikidata (Netflix ID, genres, people, countries, languages, dates, runtime, seasons, content rating,
  cross-ids) + TVmaze for series (poster, rating, cast, seasons, episodes). Sync is resumable and idempotent.
- Search by title (incl. original-language titles) and by actor, director or creator; live lookup at the sources when
  the catalog has few answers.
- Discover with combinable filters: kind, genres (any/all), moods, year range, runtime, seasons, rating, content rating,
  country, language, person, hide watched/started; best known or newest.
- Title page: Watch on Netflix (direct title link), Continue (with your position), watchlist, mark watched, all six
  states, progress (episode list for series, percent for movies), rating, like/dislike, notes, availability with its
  basis, per-field provenance, your viewing history, related titles, corrections.
- Home: Tonight with filters and reasons; Continue watching; Pick up where you left off; Recently added to watchlist;
  imported titles awaiting confirmation.
- Library (by state, with basis labels), Watchlist (priority, notes, availability changes since saving).
- Netflix CSV import, both formats: grouping, matching with review of ambiguous titles, conservative states, no
  duplicates on re-import, raw provenance, corrections after commit.
- Ownership between people, durability across restarts.
- Fire TV app: `native/App.tsx` typechecks and compiles to a Hermes bundle through FeltKit; the generated Android
  manifest is checked for every TV declaration by `scripts/build-firetv.mjs`; the debug APK compiles (see below).

### Not implemented

- Per-region availability for any provider, and providers other than Netflix: built (TMDB/JustWatch adapter, provider
  registry, filters) but **inactive without a TMDB key**; the TMDB normalizer is tested only against a schema-derived
  sample.
- Movie posters and movie ratings without TMDB (Wikidata has neither in usable form): movies show typographic posters,
  and rating-based filters and recommendation reasons mostly apply to series until TMDB is configured.
- Reading progress from Netflix or any provider: impossible without unofficial APIs or credentials (deliberately not
  done). Progress comes from you or from imports.
- Scheduled catalog refresh (syncs are started by an admin), push notifications, offline writes on the TV.
- Sign-in with Google/GitHub on the TV (FeltKit native gap N1); the TV app signs in with email and password.

### Blocked or unverified

- **Fire TV on a physical device: not yet verified.** The requirement is an APK installed by ADB on a real Fire TV;
  that needs your device and network and has not been done. Until then the native app is not complete. Unverified with
  it: D-pad focus order on Fire OS, the launcher banner, and whether `nflx://` / `netflix.com/title` links open the
  Netflix app rather than a browser on Fire OS.
- **APK compile: done and checked.** `gradlew assembleDebug` produced `app-debug.apk` (package `app.watchwell.tv`,
  min SDK 24, target 36). `aapt2 dump badging` on the APK shows a leanback-launchable activity, the TV banner,
  `android.hardware.touchscreen` and `android.software.leanback` as not required, and native code for armeabi-v7a and
  arm64-v8a (Fire TV devices). A release APK (embedded JavaScript) needs a deployed https instance, which does not
  exist yet, so it was not built.
- FeltKit's own Android path is a preview (its gap N6); the TV manifest needs this repository's plugin because
  `native.json` has no hook for it.
