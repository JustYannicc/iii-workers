// The line of a call that names more than there is room for: how many of each there are, what always
// has to stand, that there is more to read, and the names that fit. It is read only where the full
// line does not fit. A function that has such a line runs only when the person was shown the whole call.
import { isLoud, markOf } from "./line-address.ts";
import {
  approvalLine,
  fitting,
  joined,
  line,
  nothing,
  own,
  quotedName,
  saysIn,
  shorter,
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
    readonly isFirst: (name: string) => boolean;
    readonly kind: string;
    readonly names: readonly string[];
    /** Where its names are addresses: those with something odd about them, each once. */
    readonly odd?: readonly Odd[];
    readonly total: string;
  };
}

/** An address with something odd about it, and what stands behind it. */
interface Odd {
  readonly isInCapitals: boolean;
  readonly mark: string;
  readonly name: string;
}

interface Named {
  <const S extends string>(
    names: readonly string[],
    one: AddsS<S> & Literal<S> & S
  ): Part;
  <const S extends string, const P extends string>(
    names: readonly string[],
    one: Literal<S> & S,
    others: Literal<P> & P,
    isFirst?: (name: string) => boolean
  ): Part;
}

/**
 * What a call names of one kind, all of it: `named(paths, "file deleted", "files deleted")`. How
 * many there are is counted here, so the line cannot say another number than the call holds.
 *
 * `isFirst` picks the names a person should read before any other, of whichever kind: who is from
 * elsewhere among many colleagues. The line says the rest in fewer words where one of them then fits.
 */
export const named: Named = (
  names: readonly string[],
  one: string,
  others = `${one}s`,
  isFirst: (name: string) => boolean = () => false
): Part => {
  const kind = names.length === 1 ? one : others;
  return { [PART]: { isFirst, kind, names, total: `${names.length} ${kind}` } };
};

/** What is more than a letter such as ü first. */
const byLoudness = (one: Odd, other: Odd) =>
  Number(other.isInCapitals) - Number(one.isInCapitals);

/** Those of some addresses with something odd about them, each once. */
const oddAmong = (addresses: readonly string[]): readonly Odd[] =>
  [...new Set(addresses)]
    .toSorted()
    .flatMap((name) => {
      const mark = markOf(name);
      return mark === "" ? [] : [{ isInCapitals: isLoud(name), mark, name }];
    })
    .toSorted(byLoudness);

/**
 * The same part where its names are addresses, each said as `address` says it. Those with something odd
 * about them are named before anything else of the call: `ODD: "ada@…" (CYRILLIC …)`, or `Note: ` where
 * they only have letters such as ü. Where not one of them has room, the total says how many they are.
 */
export const asAddresses = ({ [PART]: part }: Part): Part => {
  const odd = oddAmong(part.names);
  return { [PART]: { ...part, odd } };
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
 * are is not the caller's to say: those a part puts first, then the others, in the order of the parts
 * and sorted within each.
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
/** Each name once, sorted: those to read first under `true`, the others under `false`. */
const sortedBy = ({ isFirst, names, odd = [] }: Part[typeof PART]) => {
  const others = new Set(names);
  // Those are named before.
  for (const { name } of odd) {
    others.delete(name);
  }
  const sorted = [...others].toSorted();
  return new Map([
    [true, sorted.filter((name) => isFirst(name))],
    [false, sorted.filter((name) => !isFirst(name))],
  ]);
};

/** How long one name may be, so that no long one keeps the others out. */
const NAME = 60;
/** What a text that may be cut leaves free for names, where it can. */
const FOR_NAMES = 70;

/**
 * Every name once with its kind, as the line says it: the ones to read first, then the others, by kind
 * and sorted in each. One that could only be cut inside its host is left out.
 * @yields {object} One name, only when it is asked for: most have no room.
 */
const inOrder = function* inOrder(parts: readonly Part[]) {
  const all = parts.map(({ [PART]: part }) => ({
    kind: part.kind,
    // The same one many times over keeps no other out.
    sorted: sortedBy(part),
  }));
  const names = [true, false].flatMap((isFirst) =>
    all.flatMap(({ kind, sorted }) =>
      (sorted.get(isFirst) ?? []).map((name) => ({ isFirst, kind, name }))
    )
  );
  for (const { isFirst, kind, name } of names) {
    const words = startedName(name, NAME);
    if (words !== undefined) {
      yield { isFirst, kind, words };
    }
  }
};

/** How many they are, for a line without room to name one. */
const howMany = (odd: readonly Odd[]): Said => {
  if (odd.length === 0) {
    return nothing;
  }
  const few = verbatim(` (${odd.length} ODD)`);
  return odd.some(({ isInCapitals }) => isInCapitals)
    ? shorter(verbatim(` (${odd.length} WITH ODD LETTERS)`), few)
    : shorter(
        verbatim(` (${odd.length} with letters like ü)`),
        verbatim(` (${odd.length} like ü)`)
      );
};

/**
 * How many of some addresses have something odd about them, behind the word for all of them where that
 * stands in their place: `` mayGo(1, files, line`files${oddCount(links)}`) ``, `files (1 ODD)`. Nothing
 * where all are plain.
 */
export const oddCount = (addresses: readonly string[]): Said =>
  howMany(oddAmong(addresses));

/** The host of an odd address where all that is odd is in it: `at "exämple.com" (with ä)`. */
const oddHost = ({ mark, name }: Odd) => {
  const host = name.slice(name.lastIndexOf("@") + 1);
  return host !== name && markOf(host) === mark
    ? `at ${quotedName(host)}`
    : undefined;
};

/** The first so many of them by name, or by their hosts, and how many more there are. */
const oddNamed = (odd: readonly Odd[], many: number, isByHost: boolean) => {
  const said = odd.slice(0, many).map((one) => {
    const words =
      (isByHost ? oddHost(one) : undefined) ??
      startedName(one.name, NAME) ??
      "a long address";
    return `${words}${one.mark}`;
  });
  const more = odd.length - many;
  return `. ${odd.some(({ isInCapitals }) => isInCapitals) ? "ODD" : "Note"}: ${said.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
};

/** As many of the names as fit in `room`, each kind said before its first. */
const someOf = (parts: readonly Part[], room: number) => {
  let some = "";
  let said: string | undefined;
  for (const { kind, words } of inOrder(parts)) {
    const before = some === "" ? ". Some of it: " : "; ";
    const next = `${kind === said ? ", " : `${before}${kind} `}${words}`;
    if (some.length + next.length > room) {
      return some;
    }
    some += next;
    said = kind;
  }
  return some;
};

/** How much room the first name takes that a person should read before any other; 0 without one. */
const firstOf = (parts: readonly Part[]) => {
  const [first] = inOrder(parts);
  return first?.isFirst === true
    ? `. Some of it: ${first.kind} ${first.words}`.length
    : 0;
};

/**
 * The line with at least one odd address by its name, in the most room that leaves one, then as many
 * more as fit, then others; undefined where there is none, or no room for one.
 */
const withOdd = (
  given: readonly Part[],
  says: (some: string, room: Omit<Room, "id">) => string
): string | undefined => {
  // Of all of them together: a letter such as ü in one part never stands before another alphabet in the next.
  const odd = given
    .flatMap(({ [PART]: part }) => part.odd ?? [])
    .toSorted(byLoudness);
  if (odd.length === 0) {
    return undefined;
  }
  const inRoom = [false, true].flatMap((isByHost) => {
    const one = oddNamed(odd, 1, isByHost);
    const room = STEPS.flat().find((each) => says(one, each).length <= SHOWN);
    return room === undefined ? [] : [{ isByHost, one, room }];
  });
  const [first] = inRoom;
  if (first === undefined) {
    return undefined;
  }
  const { isByHost, one, room } = first;
  let some = one;
  for (let many = 2; many <= odd.length; many += 1) {
    const next = oddNamed(odd, many, isByHost);
    if (says(next, room).length > SHOWN) {
      break;
    }
    some = next;
  }
  const left = SHOWN - says(some, room).length;
  return says(`${some}${someOf(given, left)}`, room);
};

const totalsLine = ({ actsFor, always, parts }: Totals): string | undefined => {
  const given = parts.filter(({ [PART]: { names } }) => names.length > 0);
  // Without anything to count, nothing tells the person how much they do not read.
  if (given.length === 0) {
    return undefined;
  }
  const counted = (isOddNamed: boolean) =>
    joined(
      given.map(
        (part) =>
          line`${verbatim(part[PART].total)}${isOddNamed ? nothing : howMany(part[PART].odd ?? [])}`
      )
    );
  const withNames = (some: string, isOddNamed = false) =>
    approvalLine(
      line`${counted(isOddNamed)}. ${always}. ${own(MORE)}${verbatim(some)}`,
      actsFor
    );
  const withOne = withOdd(given, (some, room) =>
    saysIn(withNames(some, true), { ...room, id: false })
  );
  if (withOne !== undefined) {
    return withOne;
  }
  const bare = withNames("");
  const lengthIn = (room: Omit<Room, "id">) =>
    saysIn(bare, { ...room, id: false }).length;
  const inRoomOf = (room: Omit<Room, "id">) =>
    saysIn(withNames(someOf(given, SHOWN - lengthIn(room))), {
      ...room,
      id: false,
    });
  // The words get fewer for a name to be read before any other, but nothing goes in the second round.
  const first = firstOf(given);
  if (first > 0) {
    const room = STEPS.flat().find(
      (each) => each.gone < 2 && lengthIn(each) <= SHOWN - first
    );
    if (room !== undefined) {
      return inRoomOf(room);
    }
  }
  for (const rooms of STEPS) {
    const room =
      rooms.find((each) => lengthIn(each) <= SHOWN - FOR_NAMES) ??
      rooms.find((each) => lengthIn(each) <= SHOWN);
    if (room !== undefined) {
      return inRoomOf(room);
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
