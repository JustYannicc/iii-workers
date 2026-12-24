// What a change of a contact keeps. Google replaces a whole field with what is sent, so an entry a
// call gives is laid over the one it stands for, and the parts it does not name stay; null takes a
// part away. Where an entry goes, another comes and nobody can tell whether it is the same one, a
// part few contacts have is not dropped without a word: the call is refused and names it.
import { Predicate, Schema } from "effect";

import { Entry } from "./body.ts";

type Json = typeof Schema.Json.Type;
type Parts = typeof Entry.Type;

/** A part that is the whole of others in one text, which Google puts together from them. */
interface Whole {
  readonly of: readonly string[];
  readonly part: string;
}

interface Field {
  /** By which parts two entries are the same one, the surest first. */
  readonly by: readonly {
    readonly parts: readonly string[];
    /** Only for an entry given without this part. */
    readonly unless?: string;
  }[];
  /** Parts few contacts have, which a caller may not know of. */
  readonly rare?: readonly string[];
  readonly whole?: readonly Whole[];
}

const BY_VALUE: Field = { by: [{ parts: ["value"] }] };
const LISTS = new Map<string, Field>(
  Object.entries<Field>({
    addresses: {
      by: [
        { parts: ["street", "city"] },
        { parts: ["street"] },
        { parts: ["formatted"] },
        { parts: ["city"], unless: "street" },
      ],
      rare: ["country_code", "extended", "po_box"],
      whole: [
        {
          of: [
            "city",
            "country",
            "country_code",
            "extended",
            "po_box",
            "postal_code",
            "region",
            "street",
          ],
          part: "formatted",
        },
      ],
    },
    chat: { by: [{ parts: ["username"] }] },
    custom_fields: BY_VALUE,
    emails: { ...BY_VALUE, rare: ["display_name"] },
    events: { by: [{ parts: ["date"] }] },
    internet_calls: BY_VALUE,
    nicknames: BY_VALUE,
    organizations: {
      by: [
        { parts: ["name", "title"] },
        { parts: ["name"] },
        { parts: ["title"], unless: "name" },
      ],
      rare: [
        "cost_center",
        "current",
        "domain",
        "end_date",
        "full_time_millipercent",
        "job_description",
        "location",
        "phonetic_name",
        "start_date",
        "symbol",
        "type",
      ],
    },
    phones: BY_VALUE,
    relations: { by: [{ parts: ["person"] }] },
    websites: BY_VALUE,
  })
);
/** The fields a contact holds once. */
const SINGLES = new Map<string, readonly Whole[]>(
  Object.entries<readonly Whole[]>({
    birthday: [{ of: ["day", "month", "year"], part: "text" }],
    name: [
      {
        of: ["family", "given", "middle", "prefix", "suffix"],
        part: "unstructured",
      },
      {
        of: [
          "phonetic_family",
          "phonetic_given",
          "phonetic_middle",
          "phonetic_prefix",
          "phonetic_suffix",
        ],
        part: "phonetic_full",
      },
    ],
  })
);

const isEntry = Schema.is(Entry);
const isList = Schema.is(Schema.Array(Schema.Json));

/** A part as two entries are held against each other by it: without blanks, in any case. */
const plain = (part: Json | undefined) =>
  Predicate.isString(part)
    ? part.trim().toLowerCase()
    : JSON.stringify(
        isEntry(part)
          ? Object.entries(part).toSorted(([a], [b]) => a.localeCompare(b))
          : (part ?? "")
      );

const isGiven = (part: Json | undefined) =>
  part !== undefined && part !== null && part !== "";

/** What an entry is known by; undefined when it lacks a part of that. */
const keyOf = (entry: Parts, parts: readonly string[]) =>
  parts.every((part) => isGiven(entry[part]))
    ? JSON.stringify(parts.map((part) => plain(entry[part])))
    : undefined;

/** An entry as the change makes it, and the parts nobody could say what becomes of. */
interface Laid {
  readonly entry: Parts;
  readonly open: readonly string[];
}

/** The parts of `held` that `given` takes the place of without naming them. */
const covered = (held: Parts, given: Parts, whole: readonly Whole[]) => {
  const goes: string[] = [];
  const open: string[] = [];
  for (const { of, part } of whole) {
    const named = of.filter((each) => given[each] !== undefined);
    const isOther = (each: string) => plain(held[each]) !== plain(given[each]);
    if (given[part] === undefined) {
      if (held[part] !== undefined && named.some(isOther)) {
        // It is put together anew, unless the contact has nothing but this text.
        (of.some((each) => isGiven(held[each])) ? goes : open).push(part);
      }
    } else if (named.length === 0 && given[part] !== null && isOther(part)) {
      goes.push(...of);
    }
  }
  return { goes, open };
};

const laidOver = (
  held: Parts,
  given: Parts,
  whole: readonly Whole[] = []
): Laid => {
  const { goes, open } = covered(held, given, whole);
  const kept = Object.entries(held).filter(([part]) => !goes.includes(part));
  return { entry: { ...Object.fromEntries(kept), ...given }, open };
};

/** The entry held that each one given stands for, by their places. */
const pairsOf = (
  held: readonly Parts[],
  given: readonly Parts[],
  by: Field["by"]
) => {
  const pairs = new Map<number, number>();
  for (const { parts, unless } of by) {
    const free = (
      entries: readonly Parts[],
      isTaken: (at: number) => boolean
    ) => {
      const places = new Map<string, number[]>();
      for (const [at, entry] of entries.entries()) {
        const key = isTaken(at) ? undefined : keyOf(entry, parts);
        if (key !== undefined) {
          places.set(key, [...(places.get(key) ?? []), at]);
        }
      }
      return places;
    };
    const taken = new Set(pairs.values());
    const there = free(held, (at) => taken.has(at));
    const wanted = free(
      given,
      (at) =>
        pairs.has(at) || (unless !== undefined && isGiven(given[at]?.[unless]))
    );
    for (const [key, [at, ...others]] of wanted) {
      const [one, ...more] = there.get(key) ?? [];
      // Of two that are alike nobody can tell which is meant.
      if (
        at !== undefined &&
        one !== undefined &&
        others.length + more.length === 0
      ) {
        pairs.set(at, one);
      }
    }
  }
  return pairs;
};

const asParts = (entry: Json): Parts =>
  isEntry(entry) ? entry : { value: entry };

/** The rare parts that go with entries nobody gave again, while others come without a word on them. */
const droppedBy = (
  gone: readonly Parts[],
  came: readonly Parts[],
  rare: readonly string[]
) =>
  came.length === 0
    ? []
    : rare.filter(
        (part) =>
          gone.some((entry) => isGiven(entry[part])) &&
          came.every((entry) => entry[part] === undefined)
      );

const listOver = (
  { by, rare = [], whole }: Field,
  held: readonly Parts[],
  given: readonly Parts[]
) => {
  const pairs = pairsOf(held, given, by);
  const kept = new Set(pairs.values());
  const saysMain = given.some((entry) => entry.main !== undefined);
  const laid = given.map((entry, at) => {
    const pair = pairs.get(at);
    const { main, ...before } = (pair === undefined ? {} : held[pair]) ?? {};
    // A field has one main entry, so naming one takes the mark from the other.
    return laidOver(
      saysMain || main === undefined ? before : { ...before, main },
      entry,
      whole
    );
  });
  return {
    open: [
      ...laid.flatMap(({ open }) => open),
      ...droppedBy(
        held.filter((_, at) => !kept.has(at)),
        given.filter((_, at) => !pairs.has(at)),
        rare
      ),
    ],
    value: laid.map(({ entry }) => entry),
  };
};

/** A field as a change makes it, in the words of a write, and the parts it leaves open. */
export const keeping = (name: string, held: Json, given: Json) => {
  const list = LISTS.get(name);
  const single = SINGLES.get(name);
  const named = (open: readonly string[]) => [
    ...new Set(open.map((part) => `${name}: ${part}`)),
  ];
  if (list !== undefined && isList(held) && isList(given)) {
    const { open, value } = listOver(
      list,
      held.map(asParts),
      given.map(asParts)
    );
    return { open: named(open), value };
  }
  if (single !== undefined && isEntry(held) && isEntry(given)) {
    const { entry, open } = laidOver(held, given, single);
    return { open: named(open), value: entry };
  }
  return { open: [], value: given };
};

/** An entry with null for each of `parts` it does not hold. */
const saying = (entry: Parts, parts: Iterable<string>): Parts => ({
  ...Object.fromEntries([...parts].map((part) => [part, null])),
  ...entry,
});

/**
 * What a field held, as giving it back restores it: a part the change adds is said to be none, since
 * a part that is not named stays.
 */
export const undoing = (name: string, held: Json, next: Json): Json => {
  if (LISTS.has(name) && isList(held) && isList(next)) {
    const parts = new Set(next.flatMap((each) => Object.keys(asParts(each))));
    const hasMain = parts.delete("main");
    const hadMain = held.some((each) => asParts(each).main === true);
    return held.map((each) => {
      const entry = saying(asParts(each), parts);
      return !hasMain || hadMain ? entry : { ...entry, main: false };
    });
  }
  return SINGLES.has(name) && isEntry(held) && isEntry(next)
    ? saying(held, Object.keys(next))
    : held;
};
