// What a change of a contact keeps. Google replaces a whole field with what is sent, so:
// 1. an entry given is laid over the one held that it stands for, and keeps the parts it does not
//    name; null takes a part away;
// 2. where entries go and others come, each that comes has to speak of every part of those that go;
// 3. a part that says the same as one that changes, or lies in it, has to be spoken of with it.
// What a call leaves open is refused and named, never dropped or carried over in silence. Only a
// text Google puts together from other parts goes when one of them changes.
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
  /** A text Google puts together from other parts. */
  readonly text?: { readonly of: readonly string[]; readonly part: string };
}

const DATE = ["day", "month", "year", "text"];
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
        city: ["postal_code", "region", "country"],
        country: ["country_code"],
        country_code: ["country"],
        formatted: ADDRESS,
      },
      text: { of: ADDRESS, part: "formatted" },
    },
    birthday: { by: [], follow: alike(DATE, DATE) },
    chat: known("username"),
    custom_fields: known("value"),
    emails: known("value"),
    events: known("date"),
    internet_calls: known("value"),
    name: {
      by: [],
      follow: {
        ...alike(PHONETIC, ["phonetic_full"]),
        phonetic_full: PHONETIC,
        unstructured: NAME,
      },
      text: { of: NAME, part: "unstructured" },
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
const plain = (part: Json | undefined) =>
  Predicate.isString(part)
    ? part.trim().toLowerCase()
    : JSON.stringify(
        isEntry(part)
          ? Object.entries(part).toSorted(([a], [b]) => a.localeCompare(b))
          : (part ?? "")
      );

/** Whether the parts held say all that a text put together from them does. */
const isSaidBy = (text: Json, parts: readonly (Json | undefined)[]) => {
  let left = plain(text);
  const said = parts.flatMap((part) => (isHeld(part) ? [plain(part)] : []));
  for (const each of said.toSorted((a, b) => b.length - a.length)) {
    left = left.replaceAll(each, " ");
  }
  return !/[\p{L}\p{N}]/u.test(left);
};

/** An entry held with one given laid over it, and the parts the call leaves open. */
const laidOver = (held: Parts, given: Parts, { follow = {}, text }: Field) => {
  const changes = (part: string) =>
    given[part] !== undefined && plain(given[part]) !== plain(held[part]);
  const isOpen = (part: string) =>
    isHeld(held[part]) && given[part] === undefined;
  // A whole text taken away takes nothing else with it.
  const isWord = (part: string) => part !== text?.part || given[part] !== null;
  const open = Object.entries(follow).flatMap(([part, others]) =>
    changes(part) && isWord(part) ? others.filter((other) => isOpen(other)) : []
  );
  const { [text?.part ?? ""]: whole, ...parts } = held;
  if (
    text === undefined ||
    !isOpen(text.part) ||
    !text.of.some((part) => changes(part))
  ) {
    return { entry: { ...held, ...given }, open };
  }
  return isSaidBy(
    whole ?? null,
    text.of.map((part) => held[part])
  )
    ? { entry: { ...parts, ...given }, open }
    : { entry: { ...held, ...given }, open: [...open, text.part] };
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

/** The parts of an entry that goes which one of those that come says nothing of. */
const unspoken = (gone: Parts, came: readonly Parts[], { text }: Field) =>
  Object.keys(gone).filter(
    (part) =>
      isHeld(gone[part]) &&
      came.some((entry) => entry[part] === undefined) &&
      !(
        part === text?.part &&
        isSaidBy(
          gone[part] ?? null,
          text.of.map((other) => gone[other])
        )
      )
  );

const listOver = (
  held: readonly Parts[],
  given: readonly Parts[],
  field: Field
) => {
  const pairs = pairsOf(held, given, field);
  // A field has one main entry: naming it takes the mark from the other.
  const isMainGiven = given.some((entry) => entry.main === true);
  const laid = given.map((entry, at) => {
    const place = pairs.get(at);
    const { main, ...others } = (place === undefined ? {} : held[place]) ?? {};
    const before =
      isMainGiven || main === undefined ? others : { ...others, main };
    return { place, ...laidOver(before, entry, field) };
  });
  const stays = new Set(pairs.values());
  const came = given.filter((_, at) => !pairs.has(at));
  const goes = held.map((entry, place) => ({
    open:
      stays.has(place) || came.length === 0 ? [] : unspoken(entry, came, field),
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

/** An entry that speaks of every part `others` have too: null, or not the main one, for none. */
const saying = (entry: Parts, others: readonly Parts[]): Parts => ({
  ...Object.fromEntries(
    others.flatMap((other) =>
      Object.keys(other).flatMap((part) => {
        const isThere =
          part === "main" ? other.main === true : isHeld(other[part]);
        return isThere ? [[part, part === "main" ? false : null]] : [];
      })
    )
  ),
  ...entry,
});

/**
 * What a field held, as giving it back restores it: it speaks of every part the contact has after
 * the change, since one that is not named stays or is refused.
 */
export const undoing = (name: string, held: Json, next: Json): Json => {
  if (!FIELDS.has(name)) {
    return held;
  }
  if (isList(held) && isList(next)) {
    const others = next.map(asParts);
    return held.map((entry) => saying(asParts(entry), others));
  }
  return isEntry(held) && isEntry(next) ? saying(held, [next]) : held;
};
