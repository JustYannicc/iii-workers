// Whether an archive's play and a service's are one viewing. The rule reads the same whichever of
// the two came first, so an import before a service's report and one after it end alike.
import { sameThing } from "./same-thing.ts";
import type { Item } from "./shapes.ts";

/** A play as far as matching asks. */
export interface Viewing {
  readonly at_ms: number;
  readonly finished: number;
  readonly forgotten: number;
  readonly id: string;
  readonly item: Item;
  readonly position_seconds: number | null;
  readonly started_ms: number;
  readonly viewer: string | null;
}

export interface Window {
  readonly finishedFraction: number;
  readonly mergeMinutes: number;
}

/** A start takes in what could still be the rest of it, and this much more. */
const MARGIN_MS = 5 * 60 * 1000;

const lengthMs = (a: Viewing, b: Viewing) =>
  Math.max(a.item.duration_seconds ?? 0, b.item.duration_seconds ?? 0) * 1000;

/**
 * The latest a play can have begun; undefined when nothing says. A finished play ran for most of
 * its length, whatever its source gives as the start: one that hears of a play only as it ends
 * gives a start seconds before the end, or the end itself.
 */
const beganMs = (
  { at_ms, finished, position_seconds, started_ms }: Viewing,
  leastMs: number
) => {
  const watchedMs = Math.max(
    (position_seconds ?? 0) * 1000,
    finished === 1 ? leastMs : 0
  );
  if (watchedMs === 0 && (finished === 1 || started_ms === at_ms)) {
    return;
  }
  return Math.min(started_ms, at_ms - watchedMs);
};

/** Seen again from the start once the other had ended. */
const isRewatchOf = (later: Viewing, earlier: Viewing, leastMs: number) => {
  const began = beganMs(later, leastMs);
  return earlier.finished === 1 && began !== undefined && began > earlier.at_ms;
};

/** Whether the other play ends too long after an unfinished one to be the rest of it. */
const outlasts = (other: Viewing, unfinished: Viewing) => {
  if (unfinished.finished === 1) {
    return false;
  }
  const left =
    lengthMs(unfinished, other) - (unfinished.position_seconds ?? 0) * 1000;
  return other.at_ms > unfinished.at_ms + Math.max(0, left) + MARGIN_MS;
};

/**
 * One viewing. The archive's play is the one that would be hidden, so a finished one is never
 * hidden behind a start that cannot have become it; nor is any play behind such a start the
 * person forgot, on either side.
 */
export const samePlay = (
  archived: Viewing,
  other: Viewing,
  { finishedFraction, mergeMinutes }: Window
): boolean => {
  const length = lengthMs(archived, other);
  const leastMs = length * finishedFraction;
  return (
    Math.abs(archived.at_ms - other.at_ms) <= length + mergeMinutes * 60_000 &&
    sameThing(archived.item, other.item) &&
    !isRewatchOf(archived, other, leastMs) &&
    !isRewatchOf(other, archived, leastMs) &&
    !(
      (archived.finished === 1 || other.forgotten === 1) &&
      outlasts(archived, other)
    ) &&
    !(archived.forgotten === 1 && outlasts(other, archived))
  );
};

/** Two finished plays of one item in one archive, ending closer together than it runs, or, when
 * nobody knows how long that is, than anything does. */
export const isRepeat = (
  a: Viewing,
  b: Viewing,
  { finishedFraction }: Window
): boolean =>
  a.finished === 1 &&
  b.finished === 1 &&
  a.viewer === b.viewer &&
  Math.abs(a.at_ms - b.at_ms) <
    Math.max(lengthMs(a, b) * finishedFraction, MARGIN_MS) &&
  sameThing(a.item, b.item);

/**
 * Whose play it is. A service's play that names nobody is the engine owner's, and so is the
 * archive. An archive that names nobody matches a service's plays while those are of one viewer;
 * where a service has several, the archive's plays must say which one they are.
 */
export const sameViewer = (
  archived: Viewing,
  other: Viewing,
  viewers: ReadonlyMap<string, ReadonlySet<string>>
): boolean =>
  archived.viewer === other.viewer ||
  other.viewer === null ||
  (archived.viewer === null &&
    (viewers.get(other.item.service)?.size ?? 0) <= 1);

/** Pairs plays one for one, the closest in time first. Answers other's id by archived's. */
export const pairUp = (
  archived: readonly Viewing[],
  others: readonly Viewing[],
  same: (archived: Viewing, other: Viewing) => boolean
): ReadonlyMap<string, string> => {
  const near = archived
    .flatMap((mine) =>
      others.flatMap((other) =>
        same(mine, other)
          ? [{ apart: Math.abs(mine.at_ms - other.at_ms), mine, other }]
          : []
      )
    )
    .toSorted(
      (a, b) =>
        a.apart - b.apart ||
        a.mine.at_ms - b.mine.at_ms ||
        a.other.id.localeCompare(b.other.id)
    );
  const pairs = new Map<string, string>();
  const taken = new Set<string>();
  for (const { mine, other } of near) {
    if (!pairs.has(mine.id) && !taken.has(other.id)) {
      pairs.set(mine.id, other.id);
      taken.add(other.id);
    }
  }
  return pairs;
};
