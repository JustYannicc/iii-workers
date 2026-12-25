// What a change of a contact keeps. Google replaces a whole field with what is sent, so:
// 1. an entry given is laid over the one held that it stands for, and keeps the parts it does not
//    name; null takes a part away;
// 2. where entries go and others come, each that comes has to speak of every part of those that go;
// 3. a part that says the same as one that changes, or lies in it, has to be spoken of with it, and
//    an address in another city is another address: all of it has to be;
// 4. a text that says other parts in one is old once one of them changes, also where the call gives
//    it back as it was: it goes when Google puts it together anew, and is left open otherwise.
// What a call leaves open is refused and named, never dropped or carried over in silence.
import { Predicate, Schema } from "effect";

import { Entry } from "./body.ts";

type Json = typeof Schema.Json.Type;
type Parts = typeof Entry.Type;

interface Field {
  /** What an entry is known by, the surest first; the first part of the first is its own name. */
  readonly by: readonly {
    readonly parts: readonly string[];
    /** Only between entries that lack this part. */
    readonly without?: string;
  }[];
  /** The parts to be spoken of when one changes. */
  readonly follow?: Readonly<Record<string, readonly string[]>>;
  readonly texts?: readonly Whole[];
}

/** A part that says others in one text. */
interface Whole {
  /** Whether Google puts it together from them where it is not given. */
  readonly isBuilt: boolean;
  readonly of: readonly string[];
  readonly part: string;
}

const DATE = ["day", "month", "year"];
const NAME = ["family", "given", "middle", "prefix", "suffix"];
const PHONETIC = NAME.map((part) => `phonetic_${part}`);
const ADDRESS = [
  "city",
  "country",
  "country_code",
  "extended",
  "po_box",
  "postal_code",
  "region",
  "street",
];

/** The same `to` for each part of `from`. */
const alike = (from: readonly string[], to: readonly string[]) =>
  Object.fromEntries(
    from.map((part) => [part, to.filter((other) => other !== part)])
  );

const known = (part: string): Field => ({ by: [{ parts: [part] }] });
const FIELDS = new Map<string, Field>(
  Object.entries<Field>({
    addresses: {
      by: [
        { parts: ["street", "city"] },
        { parts: ["street"] },
        { parts: ["formatted"], without: "street" },
      ],
      follow: {
        ...alike(["city"], [...ADDRESS, "type"]),
        country: ["country_code"],
        country_code: ["country"],
      },
      texts: [{ isBuilt: true, of: ADDRESS, part: "formatted" }],
    },
    birthday: {
      by: [],
      follow: alike(DATE, DATE),
      texts: [{ isBuilt: false, of: DATE, part: "text" }],
    },
    chat: known("username"),
    custom_fields: known("value"),
    emails: known("value"),
    events: known("date"),
    internet_calls: known("value"),
    name: {
      by: [],
      texts: [
        { isBuilt: true, of: NAME, part: "unstructured" },
        { isBuilt: false, of: PHONETIC, part: "phonetic_full" },
      ],
    },
    nicknames: known("value"),
    organizations: {
      by: [
        { parts: ["name", "title"] },
        { parts: ["name"] },
        { parts: ["title"], without: "name" },
      ],
    },
    phones: known("value"),
    relations: known("person"),
    websites: known("value"),
  })
);

/** Parts of an entry held that a call has to speak of. */
export interface Open {
  /** Where the entry stands among those of its field, from 1; null for a field of one. */
  readonly entry: number | null;
  readonly field: string;
  /** The part it is known by, never what that says. */
  readonly known_by: string | null;
  readonly parts: readonly string[];
}

const isEntry = Schema.is(Entry);
const isList = Schema.is(Schema.Array(Schema.Json));
const asParts = (entry: Json): Parts =>
  isEntry(entry) ? entry : { value: entry };

const isHeld = (part: Json | undefined) =>
  part !== undefined && part !== null && part !== "";

/** A part as two are held against each other: without blanks around it, in any case. */
const plain = (part: Json | undefined) => {
  if (part === undefined || !isHeld(part)) {
    return "";
  }
  return Predicate.isString(part)
    ? part.trim().toLowerCase()
    : JSON.stringify(
        isEntry(part)
          ? Object.entries(part).toSorted(([a], [b]) => a.localeCompare(b))
          : part
      );
};
const isSame = (one: Json | undefined, other: Json | undefined) =>
  plain(one) === plain(other);

/** Whether Google puts a text an entry held has together again from its parts, all it says. */
const comesAgain = (held: Parts, { isBuilt, of, part: text }: Whole) => {
  let left = plain(held[text]);
  const said = of.flatMap((part) =>
    isHeld(held[part]) ? [plain(held[part])] : []
  );
  for (const each of said.toSorted((a, b) => b.length - a.length)) {
    left = left.replaceAll(each, " ");
  }
  return isBuilt && !/[\p{L}\p{N}]/u.test(left);
};

const leavingOut = (entry: Parts, parts: readonly string[]): Parts =>
  Object.fromEntries(
    Object.entries(entry).filter(([part]) => !parts.includes(part))
  );

const partsOf = (texts: readonly Whole[]) => texts.map(({ part }) => part);

/** An entry held with one given laid over it, and the parts the call leaves open. */
const laidOver = (
  held: Parts,
  given: Parts,
  { follow = {}, texts = [] }: Field
) => {
  const changes = (part: string) =>
    given[part] !== undefined && !isSame(given[part], held[part]);
  const isOpen = (part: string) =>
    isHeld(held[part]) && given[part] === undefined;
  const followed = Object.entries(follow).flatMap(([part, others]) =>
    changes(part) ? others : []
  );
  // A text taken away takes nothing else with it.
  const said = texts.flatMap(({ of, part }) =>
    changes(part) && isHeld(given[part]) ? of : []
  );
  const asked = [...followed, ...said].filter((part) => isOpen(part));
  const old = texts.filter(
    ({ of, part }) =>
      isHeld(held[part]) && !changes(part) && of.some((each) => changes(each))
  );
  return {
    entry: leavingOut(
      { ...held, ...given },
      partsOf(old.filter((text) => comesAgain(held, text)))
    ),
    open: [
      ...asked,
      // What is given for those may change what follows them in turn: all is asked for at once.
      ...asked.flatMap((part) => (follow[part] ?? []).filter(isOpen)),
      ...partsOf(old.filter((text) => !comesAgain(held, text))),
    ],
  };
};

/** What an entry says of `parts`; undefined where it lacks one of them. */
const keyOf = (entry: Parts, parts: readonly string[]) =>
  parts.every((part) => isHeld(entry[part]))
    ? JSON.stringify(parts.map((part) => plain(entry[part])))
    : undefined;

/** The place of each entry that alone among `entries` has its key. */
const alone = (
  entries: readonly Parts[],
  { parts, without }: Field["by"][number]
) => {
  const places = new Map<string, number | null>();
  for (const [at, entry] of entries.entries()) {
    const key =
      without !== undefined && isHeld(entry[without])
        ? undefined
        : keyOf(entry, parts);
    if (key !== undefined) {
      places.set(key, places.has(key) ? null : at);
    }
  }
  return places;
};

/** Which entry held each one given stands for, by their places. */
const pairsOf = (
  held: readonly Parts[],
  given: readonly Parts[],
  { by }: Field
) => {
  const pairs = new Map<number, number>();
  for (const level of by) {
    const there = alone(held, level);
    for (const [key, at] of alone(given, level)) {
      const place = there.get(key) ?? null;
      if (
        at !== null &&
        place !== null &&
        !pairs.has(at) &&
        ![...pairs.values()].includes(place)
      ) {
        pairs.set(at, place);
      }
    }
  }
  // The only one, changed without its name, is the only one there is.
  const [name = ""] = by[0]?.parts ?? [];
  const [only] = given;
  if (
    pairs.size === 0 &&
    held.length === 1 &&
    given.length === 1 &&
    !isHeld(only?.[name])
  ) {
    pairs.set(0, 0);
  }
  return pairs;
};

/** The parts that hang together with others, of which one changed takes in the rest. */
const linkedOf = ({ follow = {}, texts = [] }: Field) => [
  ...new Set([
    ...Object.values(follow).flat(),
    ...texts.flatMap(({ of, part }) => [part, ...of]),
  ]),
];

/** One that comes, without a text that one of those that go has beside other parts. */
const withoutOld = (came: Parts, gone: readonly Parts[], field: Field) =>
  leavingOut(
    came,
    (field.texts ?? []).flatMap(({ of, part }) => {
      const from = gone.filter(
        (entry) => isHeld(entry[part]) && isSame(entry[part], came[part])
      );
      const isOld = from.every((entry) =>
        of.some((each) => !isSame(entry[each], came[each]))
      );
      return from.length > 0 && isOld ? [part] : [];
    })
  );

/** The parts of an entry that goes which one of those that come says nothing of. */
const unspoken = (gone: Parts, came: readonly Parts[], { texts = [] }: Field) =>
  Object.keys(gone).filter(
    (part) =>
      isHeld(gone[part]) &&
      came.some((entry) => entry[part] === undefined) &&
      !texts.some((text) => text.part === part && comesAgain(gone, text))
  );

const listOver = (
  held: readonly Parts[],
  given: readonly Parts[],
  field: Field
) => {
  const pairs = pairsOf(held, given, field);
  const stays = new Set(pairs.values());
  const gone = held.filter((_, place) => !stays.has(place));
  // A field has one main entry: naming it takes the mark from the other. One entry in the place of
  // one is the main one if that was.
  const isMainGiven = given.some((entry) => entry.main === true);
  const [only] = held.length === 1 && given.length === 1 ? held : [];
  const mark = only?.main === undefined ? {} : { main: only.main };
  const laid = given.map((entry, at) => {
    const place = pairs.get(at);
    if (place === undefined) {
      // Among several, one that speaks of every part there is, as an undo does, is taken as it is.
      const isWhole =
        given.length + held.length > 2 &&
        [...linkedOf(field), "main"].every((part) => entry[part] !== undefined);
      const came = {
        ...mark,
        ...(isWhole ? entry : withoutOld(entry, gone, field)),
      };
      return { came: [came], entry: came, open: [], place };
    }
    const before = held[place] ?? {};
    return {
      came: [],
      place,
      ...laidOver(
        isMainGiven ? leavingOut(before, ["main"]) : before,
        entry,
        field
      ),
    };
  });
  const came = laid.flatMap((each) => each.came);
  const goes = held.map((entry, place) => ({
    open:
      stays.has(place) || came.length === 0
        ? []
        : unspoken(
            isMainGiven ? leavingOut(entry, ["main"]) : entry,
            came,
            field
          ),
    place,
  }));
  return {
    open: [...laid, ...goes].flatMap(({ open, place }) =>
      open.length === 0 || place === undefined ? [] : [{ open, place }]
    ),
    value: laid.map(({ entry }) => entry),
  };
};

const sorted = (parts: readonly string[]) => [...new Set(parts)].toSorted();

/** A field as a change makes it, in the words of a write, and what the call leaves open. */
interface Kept {
  readonly open: readonly Open[];
  readonly value: Json;
}

/**
 * A field as a change makes it, in the words of a write, and what the call leaves open. `places` are
 * those of the entries held in the order google-contacts::people::get shows them.
 */
export const keeping = (
  name: string,
  held: Json,
  given: Json,
  places: readonly number[]
): Kept => {
  const field = FIELDS.get(name);
  if (field !== undefined && isList(held) && isList(given)) {
    const entries = held.map((entry) => asParts(entry));
    const { open, value } = listOver(entries, given.map(asParts), field);
    return {
      open: open.map(({ open: parts, place }) => ({
        entry: places[place] ?? null,
        field: name,
        known_by:
          field.by
            .map(({ parts: [part = ""] }) => part)
            .find((part) => isHeld(entries[place]?.[part])) ?? null,
        parts: sorted(parts),
      })),
      value,
    };
  }
  if (field !== undefined && isEntry(held) && isEntry(given)) {
    const { entry, open } = laidOver(held, given, field);
    return {
      open:
        open.length === 0
          ? []
          : [{ entry: null, field: name, known_by: null, parts: sorted(open) }],
      value: entry,
    };
  }
  return { open: [], value: given };
};

/**
 * An entry that speaks of every part `others` have too, and of every one that hangs together with
 * another, which Google may fill in by itself: null for none.
 */
const saying = (
  entry: Parts,
  others: readonly Parts[],
  field: Field
): Parts => ({
  ...Object.fromEntries(
    [...others.flatMap((other) => Object.keys(other)), ...linkedOf(field)].map(
      (part) => [part, null]
    )
  ),
  ...entry,
});

/**
 * What a field held, as giving it back restores it: it speaks of every part the contact has after
 * the change, since one that is not named stays or is refused, and says of each entry of a list
 * whether it was the main one, since Google may choose one by itself.
 */
export const undoing = (name: string, held: Json, next: Json): Json => {
  const field = FIELDS.get(name);
  if (field === undefined) {
    return held;
  }
  if (isList(held) && isList(next)) {
    const others = next.map(asParts);
    return held.map((entry) =>
      saying({ main: false, ...asParts(entry) }, others, field)
    );
  }
  return isEntry(held) && isEntry(next) ? saying(held, [next], field) : held;
};
