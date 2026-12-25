// Whatever a change does to a field, what it hands back sets the contact as it was: thousands of
// changes by chance, the same ones in every run, at a Google that picks a main entry by itself. A
// change that is refused is made again as the refusal asks.
import assert from "node:assert/strict";

import { Option, Schema } from "effect";
import { test } from "vitest";

import { bodyOf, Entry, heldBy } from "../src/body.ts";
import { ContactFields } from "../src/contracts.ts";
import { keeping, undoing } from "../src/keeps.ts";
import type { Open } from "../src/keeps.ts";

type Json = typeof Schema.Json.Type;
type Parts = typeof Entry.Type;

const ROUNDS = 700;

/** Chance that is the same in every run (Park and Miller's). */
const chance = (seed: number) => {
  let state = seed;
  return (below: number) => {
    state = (state * 48_271) % 2_147_483_647;
    return Math.floor((state / 2_147_483_647) * below);
  };
};
type Chance = ReturnType<typeof chance>;

/** What each part may be, few enough that entries meet; the first part is always there. */
const FIELDS = {
  addresses: {
    city: ["A", "B"],
    country: ["United States", "Germany"],
    country_code: ["US", "DE"],
    extended: ["Flat 4", "Flat 5"],
    formatted: ["Main St 1, A", "Main St 1, A, ring twice", "Main St 2 B"],
    po_box: ["12"],
    postal_code: ["1000", "2000"],
    region: ["EX", "EY"],
    street: ["Main St 1", "Main St 2"],
    type: ["home", "work"],
  },
  birthday: {
    day: [1, 2],
    month: [11, 12],
    text: ["1 December", "in winter"],
    year: [1815, 1816],
  },
  chat: {
    username: ["ada", "al", "bo"],
    protocol: ["jabber", "skype"],
    type: ["home", "work"],
  },
  custom_fields: { value: ["One", "Two"], key: ["Team", "Group"] },
  emails: {
    value: ["ada@example.com", "al@example.com", "ADA@example.com"],
    display_name: ["Ada", "Al"],
    type: ["home", "work"],
  },
  events: {
    date: [{ year: 1843 }, { year: 1844 }],
    type: ["paper", "talk"],
  },
  internet_calls: {
    value: ["sip:ada@example.com", "sip:al@example.com"],
    type: ["home", "work"],
  },
  name: {
    family: ["Lovelace", "Byron"],
    given: ["Ada", "Al"],
    middle: ["King"],
    phonetic_family: ["LUV"],
    phonetic_full: ["AY-da", "AY-da LUV"],
    phonetic_given: ["AY-da", "AL"],
    prefix: ["Countess"],
    unstructured: ["Ada Lovelace", "Ada Lovelace the First", "Al Byron"],
  },
  nicknames: {
    value: ["Ace", "Al"],
    type: ["INITIALS", "MAIDEN_NAME"],
  },
  organizations: {
    department: ["Eng", "Ops"],
    end_date: [{ year: 1852 }, { month: 2, year: 1853 }],
    name: ["Old Co", "New Co"],
    start_date: [{ year: 1833 }],
    title: ["CTO", "CEO"],
  },
  phones: {
    value: ["+1 555 0100", "+1 555 0101", "+1 555 0102"],
    type: ["home", "work"],
  },
  relations: { person: ["William", "Annabella"], type: ["spouse"] },
  websites: {
    value: ["https://example.com", "https://example.org"],
    type: ["home", "blog"],
  },
} satisfies Readonly<Record<string, Readonly<Record<string, Json[]>>>>;
const SINGLES = new Set(["birthday", "name"]);
const TEXTS = new Set(["formatted", "phonetic_full", "text", "unstructured"]);

const pick = <A>(roll: Chance, from: readonly A[]): A | undefined =>
  from[roll(from.length)];

/** A date without the parts Google leaves out, or an entry without those that are null. */
const entryOf = (roll: Chance, parts: Readonly<Record<string, Json[]>>) =>
  Object.fromEntries(
    Object.entries(parts).flatMap(([part, values]) => {
      const value = pick(roll, values);
      return value === undefined || roll(3) === 0 ? [] : [[part, value]];
    })
  );

/** One held, with each of its parts left out, as it is, changed or taken away. */
const changeOf = (
  roll: Chance,
  held: Parts,
  parts: Readonly<Record<string, Json[]>>
): Parts =>
  Object.fromEntries(
    Object.entries(parts).flatMap(([part, values]): [string, Json][] => {
      const how = roll(8);
      const now = held[part] ?? null;
      if (how < 3) {
        return [[part, now]];
      }
      if (how === 3) {
        return [[part, pick(roll, values) ?? null]];
      }
      return how === 4 ? [[part, null]] : [];
    })
  );

const isTaken = Schema.decodeUnknownOption(ContactFields);
const isList = Schema.is(Schema.Array(Entry));
const isEntry = Schema.is(Entry);
const listOf = (value: Json): readonly Parts[] => {
  if (isList(value)) {
    return value;
  }
  return isEntry(value) ? [value] : [];
};

/** What Google holds of a field once `value` is written: with one that is marked, by itself if need be. */
const written = (name: string, value: Json, marks: boolean) => {
  const fields = Schema.decodeUnknownSync(ContactFields)({ [name]: value });
  const [[field, entries] = ["", []]] = Object.entries(bodyOf(fields).body);
  const isMarked = entries.some((entry) => entry.metadata !== undefined);
  const kept =
    !marks || isMarked || SINGLES.has(name)
      ? entries
      : entries.map((entry, at) =>
          at === 0 ? { ...entry, metadata: { sourcePrimary: true } } : entry
        );
  return heldBy(field, kept).value;
};

/** The parts a refusal names, given in every entry that says nothing of them. */
const asAsked = (
  roll: Chance,
  given: readonly Parts[],
  held: readonly Parts[],
  open: readonly Open[]
): readonly Parts[] =>
  given.map((entry) => {
    const more = open.flatMap(({ entry: place, parts }) => {
      const was = held[(place ?? 1) - 1] ?? {};
      return parts.map((part): [string, Json] => {
        if (part === "main") {
          return [part, false];
        }
        const isAsItIs = roll(2) === 0 && !TEXTS.has(part);
        return [part, isAsItIs ? (was[part] ?? null) : null];
      });
    });
    const texts = more.filter(([part]) => TEXTS.has(part));
    return {
      ...Object.fromEntries(more),
      ...entry,
      ...Object.fromEntries(texts),
    };
  });

for (const [name, parts] of Object.entries(FIELDS)) {
  test(`${name}: what a change hands back sets it as it was`, () => {
    const roll = chance(name.length * 7919);
    const isOne = SINGLES.has(name);
    const inField = (entries: readonly Parts[]): Json =>
      isOne ? (entries[0] ?? null) : entries;
    let made = 0;
    let answered = 0;
    for (let round = 0; round < ROUNDS; round += 1) {
      const entries = Array.from({ length: isOne ? 1 : roll(4) }, () =>
        entryOf(roll, parts)
      );
      const main = roll(entries.length + 1);
      const start = inField(
        isOne
          ? entries
          : entries.map((entry, at) =>
              at === main ? { ...entry, main: true } : entry
            )
      );
      const kept = entries.filter(() => roll(5) > 0);
      let given: readonly Parts[] = [
        ...kept.map((entry) => changeOf(roll, entry, parts)),
        ...(isOne || roll(3) > 0 ? [] : [entryOf(roll, parts)]),
      ];
      const isAnyMarked = roll(2) === 0;
      const held = Option.isSome(isTaken({ [name]: start }))
        ? written(name, start, isAnyMarked)
        : undefined;
      if (
        held !== undefined &&
        Option.isSome(isTaken({ [name]: inField(given) }))
      ) {
        const places = listOf(held).map((_, at) => at + 1);
        let next = keeping(name, held, inField(given), places);
        const isOneForOne = listOf(held).length === 1 && given.length === 1;
        for (let tries = 0; tries < 3 && next.open.length > 0; tries += 1) {
          given = asAsked(roll, given, listOf(held), next.open);
          next = keeping(name, held, inField(given), places);
          assert.ok(
            !isOneForOne || next.open.length === 0,
            `asked twice: ${JSON.stringify([held, given, next])}`
          );
          answered += 1;
        }
        if (
          next.open.length === 0 &&
          Option.isSome(isTaken({ [name]: next.value }))
        ) {
          const before = undoing(name, held, next.value);
          // This Google marks one by itself, whether or not the contact had one before.
          const after = written(name, next.value, true);
          const undone = keeping(
            name,
            after,
            before,
            listOf(after).map((_, at) => at + 1)
          );
          const said = JSON.stringify({ after, before, given, held, undone });
          assert.deepEqual(undone.open, [], said);
          assert.deepEqual(
            written(name, undone.value, true),
            written(name, held, true),
            said
          );
          made += 1;
        }
      }
    }
    assert.ok(made > ROUNDS / 10 && answered > 0, `${made}, ${answered}`);
  });
}
