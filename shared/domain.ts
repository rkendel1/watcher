/**
 * Watchwell's vocabulary, shared by the server (feltkit/), the web app (src/) and the Fire TV app (native/).
 * Pure: no platform, no I/O.
 */

export const KINDS = ["movie", "series"] as const;
export type Kind = (typeof KINDS)[number];

export const VIEWING_STATES = ["not_started", "in_progress", "paused", "completed", "abandoned", "not_interested"] as const;
export type ViewingState = (typeof VIEWING_STATES)[number];

export const STATE_LABEL: Record<ViewingState, string> = {
  not_started: "Not started",
  in_progress: "Watching",
  paused: "Paused",
  completed: "Watched",
  abandoned: "Abandoned",
  not_interested: "Not interested",
};

/** Where a piece of personal information came from. Shown next to it. */
export const INFO_SOURCES = ["manual", "netflix-import"] as const;
export type InfoSource = (typeof INFO_SOURCES)[number];

/**
 * How certain the state is. "verified" is never used for personal state: no provider sync exists.
 *  - manual: the person set it.
 *  - imported: copied from an export as-is (a viewing date).
 *  - inferred: derived by a rule from imported evidence (e.g. a movie bookmark at ≥ 90% of its runtime).
 *  - unconfirmed: imported presence only; completion unknown until the person confirms.
 */
export const STATE_BASES = ["manual", "imported", "inferred", "unconfirmed"] as const;
export type StateBasis = (typeof STATE_BASES)[number];

export interface LibraryPatch {
  state: ViewingState;
  startedAt?: number;
  completedAt?: number;
  rewatch?: boolean;
}

/**
 * The deterministic effect of moving a library entry to a new state. Every transition is allowed (the person is the
 * authority on what they watched); the dates follow from it:
 *  - starting (in_progress) sets startedAt the first time;
 *  - completing sets completedAt (and startedAt if it was never set);
 *  - restarting a completed title is a rewatch;
 *  - moving back to not_started clears both dates.
 */
export function transition(
  current: { state: ViewingState; startedAt?: number; completedAt?: number; rewatch?: boolean } | null,
  next: ViewingState,
  now: number,
): LibraryPatch {
  const prev = current ?? { state: "not_started" as ViewingState };
  const out: LibraryPatch = { state: next, rewatch: prev.rewatch ?? false };
  if (prev.startedAt !== undefined) out.startedAt = prev.startedAt;
  if (prev.completedAt !== undefined) out.completedAt = prev.completedAt;
  switch (next) {
    case "not_started":
      delete out.startedAt;
      delete out.completedAt;
      out.rewatch = false;
      break;
    case "in_progress":
      if (prev.state === "completed") {
        out.rewatch = true;
        out.startedAt = now;
      } else if (out.startedAt === undefined) out.startedAt = now;
      break;
    case "paused":
      if (out.startedAt === undefined) out.startedAt = now;
      break;
    case "completed":
      if (out.startedAt === undefined) out.startedAt = now;
      out.completedAt = now;
      break;
    case "abandoned":
    case "not_interested":
      break;
  }
  return out;
}

/** Unfinished, as Continue Watching means it. */
export function isUnfinished(state: ViewingState | undefined): boolean {
  return state === "in_progress" || state === "paused";
}

export interface ProgressInfo {
  season?: number;
  episode?: number;
  episodeTitle?: string;
  percent?: number;
  runtimeMinutes?: number;
}

/** "S2 · E5 · 40% · 31 min left" — only parts that are known. */
export function progressLabel(p: ProgressInfo | null | undefined): string {
  if (!p) return "";
  const parts: string[] = [];
  if (p.season !== undefined) parts.push(`S${p.season}`);
  if (p.episode !== undefined) parts.push(`E${p.episode}`);
  if (p.percent !== undefined) parts.push(`${Math.round(p.percent)}%`);
  const left = remainingMinutes(p);
  if (left !== undefined) parts.push(`${left} min left`);
  return parts.join(" · ");
}

export function remainingMinutes(p: ProgressInfo): number | undefined {
  if (p.percent === undefined || !p.runtimeMinutes) return undefined;
  return Math.max(0, Math.round(p.runtimeMinutes * (1 - p.percent / 100)));
}

export const PRIORITIES = ["high", "normal", "low"] as const;
export type Priority = (typeof PRIORITIES)[number];
