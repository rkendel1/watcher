/**
 * The provider registry: streaming services Watchwell knows how to name, link to and receive availability for.
 *
 * It is configuration, versioned with the code — not user state — so it lives here rather than in a collection.
 * `capabilities` says what is actually implemented today; nothing here promises an integration that does not exist.
 * No provider offers Watchwell an authorized viewing-progress API, so `progressSync` is false for all of them.
 */

export type LaunchKind = "direct" | "provider-search" | "aggregator";

export interface ProviderDefinition {
  id: string;
  name: string;
  /** TMDB / JustWatch provider ids that mean this service (flat-rate and with-ads tiers). */
  tmdbProviderIds: number[];
  /** Regions availability is requested for. */
  regions: string[];
  /** What works now. */
  capabilities: {
    /** Sources that can say a title is on this provider. */
    availability: Array<"wikidata-netflix-id" | "tmdb-justwatch">;
    /** A title page URL built from a provider's own id. */
    directLaunch: boolean;
    historyImport: "csv" | null;
    progressSync: false;
  };
  /** The provider's own title page, when its id is known. */
  titleUrl?: (providerTitleId: string) => string;
  /** The provider's search page: a real destination, but not proof the title is there. */
  searchUrl: (title: string) => string;
  color: string;
}

export const PROVIDERS: ProviderDefinition[] = [
  {
    id: "netflix",
    name: "Netflix",
    tmdbProviderIds: [8, 1796],
    regions: ["US"],
    capabilities: { availability: ["wikidata-netflix-id", "tmdb-justwatch"], directLaunch: true, historyImport: "csv", progressSync: false },
    titleUrl: (id) => `https://www.netflix.com/title/${encodeURIComponent(id)}`,
    searchUrl: (t) => `https://www.netflix.com/search?q=${encodeURIComponent(t)}`,
    color: "#e50914",
  },
  {
    id: "prime",
    name: "Prime Video",
    tmdbProviderIds: [9, 119, 2100],
    regions: ["US"],
    capabilities: { availability: ["tmdb-justwatch"], directLaunch: false, historyImport: null, progressSync: false },
    searchUrl: (t) => `https://www.amazon.com/s?k=${encodeURIComponent(t)}&i=instant-video`,
    color: "#1399ff",
  },
  {
    id: "hulu",
    name: "Hulu",
    tmdbProviderIds: [15],
    regions: ["US"],
    capabilities: { availability: ["tmdb-justwatch"], directLaunch: false, historyImport: null, progressSync: false },
    searchUrl: (t) => `https://www.hulu.com/search?q=${encodeURIComponent(t)}`,
    color: "#1ce783",
  },
  {
    id: "disney",
    name: "Disney+",
    tmdbProviderIds: [337],
    regions: ["US"],
    capabilities: { availability: ["tmdb-justwatch"], directLaunch: false, historyImport: null, progressSync: false },
    searchUrl: () => `https://www.disneyplus.com/search`,
    color: "#113ccf",
  },
  {
    id: "max",
    name: "Max",
    tmdbProviderIds: [1899, 384],
    regions: ["US"],
    capabilities: { availability: ["tmdb-justwatch"], directLaunch: false, historyImport: null, progressSync: false },
    searchUrl: () => `https://play.max.com/search`,
    color: "#002be7",
  },
  {
    id: "appletv",
    name: "Apple TV+",
    tmdbProviderIds: [350],
    regions: ["US"],
    capabilities: { availability: ["tmdb-justwatch"], directLaunch: false, historyImport: null, progressSync: false },
    searchUrl: (t) => `https://tv.apple.com/search?term=${encodeURIComponent(t)}`,
    color: "#a2aaad",
  },
  {
    id: "paramount",
    name: "Paramount+",
    tmdbProviderIds: [531],
    regions: ["US"],
    capabilities: { availability: ["tmdb-justwatch"], directLaunch: false, historyImport: null, progressSync: false },
    searchUrl: (t) => `https://www.paramountplus.com/search/?q=${encodeURIComponent(t)}`,
    color: "#0064ff",
  },
  {
    id: "peacock",
    name: "Peacock",
    tmdbProviderIds: [386, 387],
    regions: ["US"],
    capabilities: { availability: ["tmdb-justwatch"], directLaunch: false, historyImport: null, progressSync: false },
    searchUrl: (t) => `https://www.peacocktv.com/search?q=${encodeURIComponent(t)}`,
    color: "#f7c600",
  },
];

export const PROVIDER_IDS = PROVIDERS.map((p) => p.id);

export function provider(id: string): ProviderDefinition | undefined {
  return PROVIDERS.find((p) => p.id === id);
}

export function providerForTmdb(tmdbProviderId: number): ProviderDefinition | undefined {
  return PROVIDERS.find((p) => p.tmdbProviderIds.includes(tmdbProviderId));
}

/** What an availability record's source means, in words for the person. */
export const AVAILABILITY_BASIS: Record<string, string> = {
  "wikidata-netflix-id":
    "Netflix title ID recorded on Wikidata (community-maintained). Netflix had a page for this title; current availability in your region is not verified.",
  "tmdb-justwatch": "Streaming availability from TMDB, powered by JustWatch, for the region shown, as of the verification time.",
};
