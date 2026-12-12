/**
 * Genre normalization and mood inference. Deterministic, no model.
 *
 * Sources describe genres differently ("crime thriller film", "Crime", TMDB id 80). Watchwell keeps the source's
 * own labels as subgenres and maps them onto one canonical genre vocabulary so filters work across sources.
 * Moods are NOT source data: they are inferred from canonical genres by the fixed table below, and the UI says so.
 */

export const GENRES = [
  "Action",
  "Adventure",
  "Animation",
  "Anime",
  "Biography",
  "Comedy",
  "Crime",
  "Documentary",
  "Drama",
  "Family",
  "Fantasy",
  "History",
  "Horror",
  "Music",
  "Mystery",
  "Reality",
  "Romance",
  "Science Fiction",
  "Sports",
  "Stand-up",
  "Superhero",
  "Teen",
  "Thriller",
  "War",
  "Western",
] as const;
export type Genre = (typeof GENRES)[number];

/** Keyword → canonical genre. Matched against lower-cased source labels; order does not matter (all matches apply). */
const KEYWORDS: Array<[RegExp, Genre]> = [
  [/\baction\b|martial arts|heist|spy|girls with guns|buddy cop/, "Action"],
  [/adventure|swashbuckler/, "Adventure"],
  [/animat|cartoon|stop-motion|computer-animated/, "Animation"],
  [/\banime\b/, "Anime"],
  [/biograph|biopic/, "Biography"],
  [/comed|sitcom|satir|parody|humou?r/, "Comedy"],
  [/crime|gangster|hood film|heist|police|detective|neo-noir|film noir|legal/, "Crime"],
  [/documentar|docuseries|true crime/, "Documentary"],
  [/drama|melodrama/, "Drama"],
  [/family|children|kids/, "Family"],
  [/fantas|fairy tale|sword and sorcery/, "Fantasy"],
  [/histor|period|epic|costume/, "History"],
  [/horror|slasher|zombie|supernatural|monster|vampire/, "Horror"],
  [/music|concert|musical/, "Music"],
  [/myster|whodunit|detective/, "Mystery"],
  [/reality|game show|competition|talk show/, "Reality"],
  [/romanc|romantic|love/, "Romance"],
  [/science fiction|sci-fi|speculative|cyberpunk|space|dystopi|post-apocalyptic|time travel/, "Science Fiction"],
  [/sport/, "Sports"],
  [/stand-up|standup/, "Stand-up"],
  [/superhero/, "Superhero"],
  [/teen|coming-of-age|high school/, "Teen"],
  [/thriller|suspense|psychological/, "Thriller"],
  [/\bwar\b|military/, "War"],
  [/western/, "Western"],
];

/** TMDB genre ids (movie and TV lists, as published by TMDB's /genre endpoints). */
export const TMDB_GENRES: Record<number, Genre[]> = {
  28: ["Action"], 12: ["Adventure"], 16: ["Animation"], 35: ["Comedy"], 80: ["Crime"], 99: ["Documentary"],
  18: ["Drama"], 10751: ["Family"], 14: ["Fantasy"], 36: ["History"], 27: ["Horror"], 10402: ["Music"],
  9648: ["Mystery"], 10749: ["Romance"], 878: ["Science Fiction"], 53: ["Thriller"], 10752: ["War"], 37: ["Western"],
  10759: ["Action", "Adventure"], 10762: ["Family"], 10763: ["Documentary"], 10764: ["Reality"],
  10765: ["Science Fiction", "Fantasy"], 10766: ["Drama"], 10767: ["Reality"], 10768: ["War"],
};

/** Map source genre labels onto canonical genres. Unknown labels map to nothing (they stay as subgenres). */
export function canonicalGenres(labels: readonly string[]): Genre[] {
  const out = new Set<Genre>();
  for (const raw of labels) {
    const label = raw.toLowerCase();
    for (const [re, genre] of KEYWORDS) if (re.test(label)) out.add(genre);
  }
  return GENRES.filter((g) => out.has(g));
}

/** "crime thriller film" → "crime thriller"; "drama television series" → "drama". Display form of a source label. */
export function subgenreLabel(label: string): string {
  return label
    .replace(/\b(feature |television |tv |web |animated )?(film|movie|series|programme|program|show|genre)s?\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

export const MOODS = [
  "Suspenseful",
  "Funny",
  "Feel-good",
  "Thought-provoking",
  "Dark",
  "Romantic",
  "Adrenaline",
  "Escapist",
  "Heartfelt",
  "Scary",
  "Real stories",
] as const;
export type Mood = (typeof MOODS)[number];

/** The inference table. A title has a mood when any of its canonical genres is listed for it. */
export const MOOD_RULES: Record<Mood, Genre[]> = {
  Suspenseful: ["Thriller", "Mystery", "Crime", "Horror"],
  Funny: ["Comedy", "Stand-up"],
  "Feel-good": ["Family", "Animation", "Music", "Romance"],
  "Thought-provoking": ["Science Fiction", "Documentary", "History", "Biography"],
  Dark: ["Crime", "Horror", "War"],
  Romantic: ["Romance"],
  Adrenaline: ["Action", "Adventure", "War", "Sports", "Superhero"],
  Escapist: ["Fantasy", "Adventure", "Science Fiction", "Animation", "Anime", "Superhero"],
  Heartfelt: ["Drama", "Romance", "Biography", "Family"],
  Scary: ["Horror"],
  "Real stories": ["Documentary", "Biography", "History", "Reality"],
};

export function inferMoods(genres: readonly string[]): Mood[] {
  const has = new Set(genres);
  // Feel-good excludes titles that are also dark: a family horror film is not feel-good.
  const dark = genres.some((g) => g === "Horror" || g === "War" || g === "Crime" || g === "Thriller");
  return MOODS.filter((m) => MOOD_RULES[m].some((g) => has.has(g)) && !(m === "Feel-good" && dark));
}
