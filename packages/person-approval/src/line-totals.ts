// The line of a call that names more than there is room for: how many of each there are, what always
// has to stand, that there is more to read, and the names that fit. It is read only where the full
// line does not fit. A function that has such a line runs only when the person was shown the whole call.
import {
  approvalLine,
  fitting,
  joined,
  line,
  own,
  saysIn,
  SHOWN,
  shown,
  startedName,
  STEPS,
  verbatim,
} from "./line-words.ts";
import type { ActsFor, AddsS, Literal, Room, Said } from "./line-words.ts";

const PART: unique symbol = Symbol("some of what a call names");
const TOTALS: unique symbol = Symbol(
  "a line, or the totals where it is too long"
);

/** All of one kind that a call names, which only `named` makes. */
export interface Part {
  readonly [PART]: {
    readonly kind: string;
    readonly names: readonly string[];
    readonly total: string;
  };
}

interface Named {
  <const S extends string>(
    names: readonly string[],
    one: AddsS<S> & Literal<S> & S
  ): Part;
  <const S extends string, const P extends string>(
    names: readonly string[],
    one: Literal<S> & S,
    others: Literal<P> & P
  ): Part;
}

/**
 * What a call names of one kind, all of it: `named(paths, "file deleted", "files deleted")`. How
 * many there are is counted here, so the line cannot say another number than the call holds.
 */
export const named: Named = (
  names: readonly string[],
  one: string,
  others = `${one}s`
): Part => {
  const kind = names.length === 1 ? one : others;
  return { [PART]: { kind, names, total: `${names.length} ${kind}` } };
};

/** What stands in the line of a call that names more than fits. */
export interface Totals {
  /** Whose account it acts for. An id that matters to the person belongs into `always`. */
  readonly actsFor?: ActsFor | undefined;
  /**
   * What the person has to read in the line itself, whatever else there is: what happens and where,
   * who gets it, how much money, that it is for good. The call is refused when it does not fit.
   * `shorter` and `mayGo` say what of it may be said in fewer words, or go; the rest always stands.
   */
  readonly always: Said;
  /** What the call names, the kind that matters most first: a deletion before a change. */
  readonly parts: readonly Part[];
}

/** A line, and the totals to read where it is too long; only `elseTotals` makes one. */
export interface ElseTotals {
  readonly [TOTALS]: { readonly full: Said; readonly totals: Totals };
}

/**
 * The full line of a call, or, only where that does not fit, its totals: how many of each the call
 * names, `always`, that there is more to read, and the names there is room for. Which names those
 * are is not the caller's to say: they stand in the order of the parts, and sorted within each.
 *
 * The full line says every name whole: `cutList` in it is `exactList`. Where a part marked with `mayGo`
 * had to go from it, it ends by saying that there is more to read.
 *
 * Only `askedWithTotals` takes such a line.
 */
export const elseTotals = (full: Said, totals: Totals): ElseTotals => ({
  [TOTALS]: { full, totals },
});

/** What tells the person that the line is not all of it. */
const MORE = "More: open the whole call";
/** How long one name may be, so that no long one keeps the others out. */
const NAME = 60;
/** What a text that may be cut leaves free for names, where it can. */
const FOR_NAMES = 70;

/** As many of the names as fit in `room`, by kind. */
const someOf = (parts: readonly Part[], room: number) => {
  let some = "";
  for (const { [PART]: part } of parts) {
    // Each name once: the same one many times over keeps no other out.
    const names = [...new Set(part.names)].toSorted();
    for (const [at, name] of names.entries()) {
      const before = some === "" ? ". Some of it: " : "; ";
      const next = `${at === 0 ? `${before}${part.kind} ` : ", "}${startedName(name, NAME)}`;
      if (some.length + next.length > room) {
        return some;
      }
      some += next;
    }
  }
  return some;
};

const totalsLine = ({ actsFor, always, parts }: Totals): string | undefined => {
  const given = parts.filter(({ [PART]: { names } }) => names.length > 0);
  // Without anything to count, nothing tells the person how much they do not read.
  if (given.length === 0) {
    return undefined;
  }
  const counted = given.map(({ [PART]: { total } }) => verbatim(total));
  const withNames = (some: string) =>
    approvalLine(
      line`${joined(counted)}. ${always}. ${own(MORE)}${verbatim(some)}`,
      actsFor
    );
  const bare = withNames("");
  const lengthIn = (room: Omit<Room, "id">) =>
    saysIn(bare, { ...room, id: false }).length;
  for (const rooms of STEPS) {
    const room =
      rooms.find((each) => lengthIn(each) <= SHOWN - FOR_NAMES) ??
      rooms.find((each) => lengthIn(each) <= SHOWN);
    if (room !== undefined) {
      const some = someOf(given, SHOWN - lengthIn(room));
      return saysIn(withNames(some), { ...room, id: false });
    }
  }
  return undefined;
};

/** Whether a line has totals to read where it is too long. */
export const hasTotals = (says: ElseTotals | Said): says is ElseTotals =>
  TOTALS in says;

/** What the person reads of a call, or undefined when no line can say what has to stand in it. */
export const readOf = (says: ElseTotals | Said): string | undefined =>
  hasTotals(says)
    ? (fitting(says[TOTALS].full, MORE) ?? totalsLine(says[TOTALS].totals))
    : shown(says);
