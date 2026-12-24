// What the person reads before something in Anki goes for good: what, how much of it, and what is
// lost; that every field a call can give is in it; and that the gate shows all of it, or the call
// is refused.
import assert from "node:assert/strict";

import { Effect, Layer, Schema, Struct } from "effect";
import { call, serve, testLayer } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { REFUSED } from "person-approval/line";
import { unshownFields } from "person-approval/testing";
import { test } from "vitest";

import { activityLive } from "../src/activity.ts";
import { approved } from "../src/approved.ts";
import { bridgeLive } from "../src/bridge.ts";
import {
  cardsForget,
  cardsReschedule,
  decksDelete,
  describeCardsForget,
  describeCardsReschedule,
  describeDecksDelete,
  describeFsrsOptimize,
  describeFsrsSwitch,
  describeFullDownload,
  describeMediaDelete,
  describeNotesChangeType,
  describeNotesDelete,
  describeNotesFindReplace,
  describeNoteTypesDelete,
  describeTagsRemove,
  fsrsOptimize,
  fsrsSwitch,
  fullDownload,
  mediaDelete,
  notesChangeType,
  notesDelete,
  notesFindReplace,
  noteTypesDelete,
  tagsRemove,
} from "../src/contracts.ts";
import { settings } from "../src/settings.ts";

const live = serve(...approved).pipe(
  Layer.provide(bridgeLive),
  Layer.provide(activityLive),
  Layer.provide(
    settings.of({
      checkEveryMinutes: 1,
      maxFileMegabytes: 1,
      serve: false,
      syncAfterWrites: false,
      syncEveryMinutes: 10,
    })
  ),
  Layer.provideMerge(testLayer({ name: "anki" }))
);

const lineOf = async <I>(
  contract: FunctionSpec<
    { readonly arguments: I },
    { readonly summary: string },
    never
  >,
  input: I
) => {
  const { summary } = await Effect.runPromise(
    call(contract, { arguments: input }).pipe(Effect.provide(live))
  );
  return summary;
};

const NOTHING = {
  cards: 0,
  config: 0,
  deck_config: 0,
  decks: 0,
  graves: 0,
  notes: 0,
  notetypes: 0,
  revlog: 0,
  tags: 0,
};

const seen = {
  examples: ["hola", "gato", "perro"],
  matched: 340,
  selection: "0123456789abcdef",
};
const query = "tag:x";
const LONG = "a long name ".repeat(40);

/** What the notes or cards are is held by their fingerprint; the line says how many and the first. */
const fingerprint = {
  "seen.selection":
    "it is the fingerprint itself: another selection, or another word in it, is refused",
};
const held = {
  ...fingerprint,
  ids: "seen.selection",
  query: "seen.selection",
};
const SEEN = [
  { seen: { ...seen, matched: 341 } },
  { seen: { ...seen, examples: ["adiós", "gato", "perro"] } },
];
const crowd = { seen: { ...seen, examples: [LONG, LONG, LONG] } };

const FIT = {
  cards_now: 340,
  deck: "Spanish",
  decks_now: 3,
  params_now: [0.1955, 1.1922],
  preset_now: "Languages",
  reviews_now: 1052,
};

const checks = [
  {
    contract: cardsForget,
    says: 'Reset 340 Anki cards to new, in their old place among the new ones: "hola", "gato", "perro" and 337 more. When each was due is lost',
    unshown: async () =>
      await unshownFields({
        contract: cardsForget,
        crowd,
        held,
        lineOf: async (input) => await lineOf(describeCardsForget, input),
        plain: { query, seen },
        samples: [
          ...SEEN,
          { reset_counts: true },
          { restore_position: false },
          { reset_counts: true, restore_position: false },
        ],
      }),
    line: async () => await lineOf(describeCardsForget, { query, seen }),
  },
  {
    contract: cardsReschedule,
    line: async () =>
      await lineOf(describeCardsReschedule, { days: "3-7!", query, seen }),
    says: 'Set 340 Anki cards due in 3 to 7 days, as their interval too: "hola", "gato", "perro" and 337 more. When each was due is lost',
    unshown: async () =>
      await unshownFields({
        contract: cardsReschedule,
        crowd,
        held,
        lineOf: async (input) => await lineOf(describeCardsReschedule, input),
        plain: { days: "3", query, seen },
        samples: [
          ...SEEN,
          { days: "4" },
          { days: "3!" },
          { days: "3-7" },
          { days: "3-7!" },
        ],
      }),
  },
  {
    contract: decksDelete,
    line: async () =>
      await lineOf(describeDecksDelete, {
        deck: "Spanish",
        seen,
        subdecks_now: ["Spanish::Verbs", "Spanish::Verbs::Past"],
      }),
    says: 'Delete the Anki deck "Spanish" for good with 2 decks below it ("Verbs", "Verbs::Past"), 340 cards: "hola", "gato", "perro" and 337 more. Their reviews no longer belong to any card',
    unshown: async () =>
      await unshownFields({
        contract: decksDelete,
        crowd,
        held: fingerprint,
        lineOf: async (input) => await lineOf(describeDecksDelete, input),
        plain: { deck: "Spanish", seen, subdecks_now: ["Spanish::Verbs"] },
        samples: [
          ...SEEN,
          { deck: "French" },
          { subdecks_now: [] },
          { subdecks_now: ["Spanish::Nouns"] },
          { subdecks_now: ["Spanish::Nouns", "Spanish::Verbs"] },
        ],
      }),
  },
  {
    contract: noteTypesDelete,
    line: async () =>
      await lineOf(describeNoteTypesDelete, {
        cards_now: 1,
        note_type: "Verbs",
        seen: { ...seen, examples: ["hola"], matched: 1 },
      }),
    says: 'Delete the Anki note type "Verbs" for good, with 1 note, 1 card: "hola". Their reviews no longer belong to any card',
    unshown: async () =>
      await unshownFields({
        contract: noteTypesDelete,
        crowd,
        held: fingerprint,
        lineOf: async (input) => await lineOf(describeNoteTypesDelete, input),
        plain: { cards_now: 680, note_type: "Verbs", seen },
        samples: [...SEEN, { cards_now: 681 }, { note_type: "Nouns" }],
      }),
  },
  {
    contract: notesDelete,
    line: async () =>
      await lineOf(describeNotesDelete, { cards_now: 680, query, seen }),
    says: 'Delete 340 Anki notes for good, with 680 cards: "hola", "gato", "perro" and 337 more. Their reviews no longer belong to any card',
    unshown: async () =>
      await unshownFields({
        contract: notesDelete,
        crowd,
        held,
        lineOf: async (input) => await lineOf(describeNotesDelete, input),
        plain: { cards_now: 680, query, seen },
        samples: [...SEEN, { cards_now: 681 }],
      }),
  },
  {
    contract: notesChangeType,
    line: async () =>
      await lineOf(describeNotesChangeType, {
        cards_lost_now: 12,
        fields_lost_now: ["Extra", "Source"],
        moves_now: [
          { from: "Front", to: "Front" },
          { from: "Meaning", to: "Back" },
        ],
        note_type: "Basic",
        query,
        seen,
      }),
    says: 'Move 340 Anki notes to the note type "Basic": "hola", "gato", "perro" and 337 more. "Meaning" becomes "Back". 12 of their cards go, and their reviews no longer belong to any card. What is in "Extra", "Source" is lost',
    unshown: async () =>
      await unshownFields({
        contract: notesChangeType,
        crowd,
        held,
        lineOf: async (input) => await lineOf(describeNotesChangeType, input),
        plain: {
          cards_lost_now: 0,
          fields_lost_now: [],
          moves_now: [],
          note_type: "Basic",
          query,
          seen,
        },
        samples: [
          ...SEEN,
          { cards_lost_now: 1 },
          { cards_lost_now: 2 },
          { fields_lost_now: ["Extra"] },
          { fields_lost_now: ["Extra", "Source"] },
          { moves_now: [{ from: "Q", to: "Front" }] },
          { moves_now: [{ from: "Q", to: "Back" }] },
          { moves_now: [{ from: "A", to: "Back" }] },
          { note_type: "Cloze" },
        ],
      }),
  },
  {
    contract: notesFindReplace,
    line: async () =>
      await lineOf(describeNotesFindReplace, {
        query,
        replacement: "X",
        search: "hola",
        seen,
        would_change_now: 12,
      }),
    says: 'Replace "hola" in any case with "X" in every field of 12 of 340 Anki notes: "hola", "gato", "perro" and 337 more. The old text is not kept',
    unshown: async () =>
      await unshownFields({
        contract: notesFindReplace,
        crowd,
        held,
        lineOf: async (input) => await lineOf(describeNotesFindReplace, input),
        plain: {
          query,
          replacement: "X",
          search: "hola",
          seen,
          would_change_now: 12,
        },
        samples: [
          ...SEEN,
          { field: "Front" },
          { field: "Back" },
          { match_case: true },
          { regex: true },
          { match_case: true, regex: true },
          { replacement: "Y" },
          { replacement: "" },
          { search: "adiós" },
          { would_change_now: 13 },
        ],
      }),
  },
  {
    contract: tagsRemove,
    line: async () =>
      await lineOf(describeTagsRemove, {
        query,
        seen,
        tags: ["lang"],
        tags_going_now: ["lang", "lang::es", "lang::es::verbs"],
      }),
    says: 'Take the tags "lang", "lang::es", "lang::es::verbs" off 340 Anki notes: "hola", "gato", "perro" and 337 more. Nothing says afterwards which had them',
    unshown: async () =>
      await unshownFields({
        contract: tagsRemove,
        crowd,
        held: {
          ...held,
          tags: "tags_going_now: every tag that taking these off takes off, and nothing goes when there are others",
        },
        lineOf: async (input) => await lineOf(describeTagsRemove, input),
        plain: { query, seen, tags: ["lang"], tags_going_now: ["lang"] },
        samples: [
          ...SEEN,
          { tags_going_now: ["lang", "lang::es"] },
          { tags_going_now: ["Lang"] },
          { tags_going_now: [] },
        ],
      }),
  },
  {
    contract: mediaDelete,
    line: async () =>
      await lineOf(describeMediaDelete, {
        filenames: ["hola.mp3", "hola.png"],
        selection_now: "0123456789abcdef",
        still_used_now: 1,
      }),
    says: 'Delete 2 media files from Anki on every device: "hola.mp3", "hola.png". Notes still use 1 of them',
    unshown: async () =>
      await unshownFields({
        contract: mediaDelete,
        crowd: { filenames: Array.from({ length: 9 }, (_, at) => `${at}.png`) },
        held: {
          selection_now:
            "it is the fingerprint itself: another file under one of the names is refused",
        },
        lineOf: async (input) => await lineOf(describeMediaDelete, input),
        plain: {
          filenames: ["hola.mp3", "hola.png"],
          selection_now: "0123456789abcdef",
          still_used_now: 0,
        },
        samples: [
          { filenames: ["hola.mp3"] },
          { filenames: ["hola.mp3", "hola.jpg"] },
          { still_used_now: 1 },
          { still_used_now: 2 },
        ],
      }),
  },
  {
    contract: fsrsSwitch,
    line: async () =>
      await lineOf(describeFsrsSwitch, {
        cards_lost_now: 12,
        cards_now: 340,
        enabled: false,
      }),
    says: "Switch FSRS off for the whole Anki collection. What it remembers of 340 cards is dropped. Switching it on again does not give 12 of them back what they have now",
    unshown: async () =>
      await unshownFields({
        contract: fsrsSwitch,
        crowd: {},
        held: {},
        lineOf: async (input) => await lineOf(describeFsrsSwitch, input),
        plain: { cards_lost_now: 0, cards_now: 340, enabled: false },
        samples: [
          { cards_lost_now: 1 },
          { cards_lost_now: 2 },
          { cards_now: 341 },
          { enabled: true },
          { cards_lost_now: 2, enabled: true },
        ],
      }),
  },
  {
    contract: fsrsOptimize,
    line: async () => await lineOf(describeFsrsOptimize, FIT),
    says: 'Fit FSRS anew to 1052 reviews for the Anki deck "Spanish", whose options "Languages" 3 decks use. It then remembers 340 cards otherwise, and the parameters it has now are not kept',
    unshown: async () =>
      await unshownFields({
        contract: fsrsOptimize,
        crowd: {},
        held: {
          params_now:
            "itself: they say nothing to a person, and fitted otherwise by then they are refused",
        },
        lineOf: async (input) => await lineOf(describeFsrsOptimize, input),
        plain: FIT,
        samples: [
          { cards_now: 1 },
          { deck: "French" },
          { decks_now: 1 },
          { preset_now: "Default" },
          { reviews_now: 1053 },
        ],
      }),
  },
  {
    contract: fullDownload,
    line: async () =>
      await lineOf(describeFullDownload, {
        discards_now: { ...NOTHING, notes: 1, revlog: 12 },
      }),
    says: "Replace the Anki collection here with the sync server's copy. Changes made here that never synced are lost: 1 note, 12 reviews",
    unshown: async () =>
      await unshownFields({
        contract: fullDownload,
        crowd: {},
        held: {},
        lineOf: async (input) => await lineOf(describeFullDownload, input),
        plain: { discards_now: NOTHING },
        samples: Struct.keys(NOTHING).flatMap((kind) => [
          { discards_now: { ...NOTHING, [kind]: 1 } },
          { discards_now: { ...NOTHING, [kind]: 2 } },
        ]),
      }),
  },
] as const;

test("every function that asks the person is gone through here", () => {
  const asking = approved.flatMap(({ spec }) =>
    spec.approvalDescribe === undefined || spec.refuses !== undefined
      ? []
      : [spec.id]
  );
  assert.deepEqual(
    checks.map(({ contract }) => contract.id).toSorted(),
    asking.toSorted()
  );
});

for (const { contract, line, says, unshown } of checks) {
  test(`${contract.id} says what goes, how much of it, and what is lost`, async () => {
    assert.equal(await line(), says);
  });

  test(`${contract.id}: every field it takes changes the line, beside a long text too`, async () => {
    assert.deepEqual(await unshown(), []);
  });
}

for (const [kind, long] of [
  ["words", LONG],
  ["control characters", "\u0001".repeat(300)],
  ["characters that turn the line round", "\u202E".repeat(300)],
] as const) {
  test(`notes' own text is cut to what the gate shows: ${kind}`, async () => {
    const line = await lineOf(describeNotesDelete, {
      cards_now: 680,
      query,
      seen: { ...seen, examples: [long, long, long] },
    });
    assert.ok(line.length <= 256, `${line.length}: ${line}`);
    assert.doesNotMatch(line, /[\p{Cc}\u202E]/u);
    assert.match(
      line,
      /…" and 337 more\. Their reviews no longer belong to any card$/u
    );
  });
}

test("names, tags, files and texts to replace are never cut: what does not fit is refused, and the line says so", async () => {
  const many = Array.from({ length: 30 }, (_, at) => `lesson-${at}.png`);
  const files = {
    filenames: many,
    selection_now: "0123456789abcdef",
    still_used_now: 0,
  };
  const tags = { query, seen, tags: ["a"], tags_going_now: many };
  const deck = { deck: LONG, seen, subdecks_now: [] };
  const below = {
    deck: "Spanish",
    seen,
    subdecks_now: many.map((name) => `Spanish::${name}`),
  };
  const text = {
    query,
    replacement: LONG,
    search: "hola",
    seen,
    would_change_now: 1,
  };
  assert.deepEqual(
    await Promise.all([
      lineOf(describeMediaDelete, files),
      lineOf(describeTagsRemove, tags),
      lineOf(describeDecksDelete, deck),
      lineOf(describeDecksDelete, below),
      lineOf(describeNotesFindReplace, text),
    ]),
    Array.from(
      { length: 5 },
      () => `${REFUSED}it is too much to show you whole`
    )
  );
  assert.ok(!Schema.is(mediaDelete.input)(files));
  assert.ok(!Schema.is(tagsRemove.input)(tags));
  assert.ok(!Schema.is(decksDelete.input)(deck));
  assert.ok(!Schema.is(decksDelete.input)(below));
  assert.ok(!Schema.is(notesFindReplace.input)(text));
});

/** The line of a move of notes whose fields, called so, all get another name. */
const renaming = async (names: readonly string[]) => {
  const input = {
    cards_lost_now: 0,
    fields_lost_now: [],
    moves_now: names.map((from, at) => ({ from, to: `Side ${at}` })),
    note_type: "Basic",
    query,
    seen,
  };
  assert.ok(Schema.is(notesChangeType.input)(input));
  const line = await lineOf(describeNotesChangeType, input);
  assert.ok(line.length <= 256, line);
  return line;
};

test("fields that get another name are named as far as they fit, the rest counted, and never refused", async () => {
  assert.match(
    await renaming(["Q", "A"]),
    /\. "Q" becomes "Side 0", "A" becomes "Side 1"\. No card goes/u
  );
  assert.match(
    await renaming(Array.from({ length: 30 }, (_, at) => `Field ${at}`)),
    /\. "Field 0" becomes "Side 0", .*, \d+ more fields change name\. No card goes/u
  );
  assert.match(
    await renaming([LONG]),
    /more\. 1 field changes name\. No card/u
  );
});

test("that fields change name always stands: what the notes say goes before it", async () => {
  const input = {
    cards_lost_now: 12,
    fields_lost_now: ["Example sentence with its source and page ".repeat(2)],
    moves_now: [
      { from: "Front", to: "Q" },
      { from: "Back", to: "A" },
    ],
    note_type: "Basic",
    query,
    seen: { ...seen, examples: [LONG, LONG, LONG] },
  };
  const line = await lineOf(describeNotesChangeType, input);
  assert.ok(Schema.is(notesChangeType.input)(input));
  assert.match(
    line,
    /^Move 340 Anki notes to the note type "Basic".*\. (?:"Front" becomes "Q"|2 fields change name)/u
  );
  assert.match(line, /What is in "Example .*" is lost$/u);
  // With no room for even that, the call is refused.
  const full = { ...input, fields_lost_now: ["x".repeat(150)] };
  assert.equal(
    await lineOf(describeNotesChangeType, full),
    `${REFUSED}it is too much to show you whole`
  );
  assert.ok(!Schema.is(notesChangeType.input)(full));
});

test("what the notes say goes too where no field changes name", async () => {
  const input = {
    cards_lost_now: 12,
    fields_lost_now: [
      "Vocabulary-Furigana",
      "Vocabulary-Kana",
      "Vocabulary-English",
    ],
    moves_now: [{ from: "Front", to: "Front" }],
    note_type: "Japanese vocabulary, both ways",
    query,
    seen: { ...seen, examples: [LONG, LONG, LONG] },
  };
  assert.ok(Schema.is(notesChangeType.input)(input));
  const line = await lineOf(describeNotesChangeType, input);
  assert.match(
    line,
    /^Move 340 Anki notes to the note type "Japanese vocabulary, both ways"\. 12 of/u
  );
  assert.match(line, /"Vocabulary-English" is lost$/u);
});

test("a line over a thousand renamed fields is written at once", async () => {
  const started = performance.now();
  const line = await renaming(
    Array.from({ length: 1000 }, (_, at) => `Field ${at}`)
  );
  assert.match(line, /, \d+ more fields change name\. No card goes/u);
  assert.ok(performance.now() - started < 1000);
});

test("a tag with a space in it, which Anki would read as two, is refused", () => {
  const plain = { query, seen, tags_going_now: ["x", "y"] };
  assert.ok(Schema.is(tagsRemove.input)({ ...plain, tags: ["x", "y"] }));
  assert.ok(!Schema.is(tagsRemove.input)({ ...plain, tags: ["x y"] }));
  assert.ok(!Schema.is(tagsRemove.input)({ ...plain, tags: ["x\u3000y"] }));
  assert.ok(!Schema.is(tagsRemove.input)({ ...plain, tags: [] }));
});
