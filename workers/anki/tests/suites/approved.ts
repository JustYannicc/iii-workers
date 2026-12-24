// What a preview tells the person, against what Anki's own library then does: every tag, card and
// field that goes is named or counted, and a change made after the preview is refused, a changed
// word included. The bridge is asked directly, on a collection that syncs with nobody, so that the
// changes Anki makes only without a sync are tried too.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Schema } from "effect";
import { afterAll, test } from "vitest";

import { device } from "../device.ts";

const root = mkdtempSync(path.join(tmpdir(), "anki-approved-"));
const anki = await device();
await anki.must("configure", { folder: path.join(root, "collection") });

const Seen = Schema.Struct({
  examples: Schema.Array(Schema.String),
  matched: Schema.Int,
  selection: Schema.String,
});
const Noted = Schema.Struct({
  cards: Schema.Array(Schema.Int),
  fields: Schema.Record(Schema.String, Schema.String),
  id: Schema.Int,
  tags: Schema.Array(Schema.String),
});

const add = async (
  fields: Readonly<Record<string, string>>,
  more: {
    readonly deck?: string;
    readonly note_type?: string;
    readonly tags?: readonly string[];
  } = {}
) =>
  Schema.decodeUnknownSync(Noted)(
    await anki.must("notes.add", {
      allow_duplicate: true,
      deck: "Default",
      note_type: "Basic",
      ...more,
      fields,
    })
  );

const read = async (id: number) => {
  const found = Schema.decodeUnknownSync(
    Schema.Struct({ notes: Schema.Array(Noted) })
  )(await anki.must("notes.get", { ids: [id] }));
  const [note] = found.notes;
  assert.ok(note !== undefined);
  return note;
};

type Args = Parameters<typeof anki.must>[1];

/** What a preview answers, decoded as `schema` says. */
const preview = async <A>(op: string, args: Args, schema: Schema.Decoder<A>) =>
  Schema.decodeUnknownSync(schema)(await anki.must(`${op}.preview`, args));

const failureOf = async (op: string, args: Args) => {
  const { failure } = await anki.ask(op, args);
  return failure?._tag;
};

const Selected = Schema.Struct({ seen: Seen });
const WithCards = Schema.Struct({ cards: Schema.Int, seen: Seen });
const Replacing = Schema.Struct({ seen: Seen, would_change: Schema.Int });
const Untagging = Schema.Struct({
  seen: Seen,
  tags_going: Schema.Array(Schema.String),
});
const Moving = Schema.Struct({
  cards_lost: Schema.Int,
  fields_lost: Schema.Array(Schema.String),
  moves: Schema.Array(
    Schema.Struct({ from: Schema.String, to: Schema.String })
  ),
  seen: Seen,
});

test("taking a tag off names every tag that goes: those below it, in any case, and no other", async () => {
  const note = await add(
    { Back: "eat", Front: "comer" },
    { tags: ["lang", "lang::es", "Lang::es::verbs", "language", "keep"] }
  );
  const input = { ids: [note.id], tags: ["lang"] };
  const { seen, tags_going } = await preview("tags.remove", input, Untagging);
  assert.deepEqual(
    tags_going.map((tag) => tag.toLowerCase()),
    ["lang", "lang::es", "lang::es::verbs"]
  );
  // Another tag below it since the preview: the person did not read about it.
  await anki.must("tags.add", {
    dry_run: false,
    ids: [note.id],
    tags: ["lang::fr"],
  });
  const stale = { ...input, seen, tags_going_now: tags_going };
  assert.equal(await failureOf("tags.remove", stale), "NotWhatWasApproved");
  const now = await preview("tags.remove", input, Untagging);
  await anki.must("tags.remove", {
    ...input,
    seen: now.seen,
    tags_going_now: now.tags_going,
  });
  const after = await read(note.id);
  assert.deepEqual(after.tags.toSorted(), ["keep", "language"]);
});

test("a tag with a space in it is refused, since Anki reads two", async () => {
  const note = await add({ Front: "two tags" }, { tags: ["x", "y"] });
  const ids = [note.id];
  const { seen } = await preview(
    "tags.remove",
    { ids, tags: ["x"] },
    Untagging
  );
  const input = { ids, tags: ["x y"] };
  assert.deepEqual(
    [
      await failureOf("tags.remove.preview", input),
      await failureOf("tags.remove", {
        ...input,
        seen,
        tags_going_now: ["x", "y"],
      }),
    ],
    ["BadInput", "BadInput"]
  );
});

test("moving notes to another type says which cards and fields go, and holds to it", async () => {
  await anki.must("note-types.create", {
    copy_of: "Basic (and reversed card)",
    fields: ["Front", "Back", "Source"],
    name: "Three",
  });
  const note = await add(
    { Back: "hello", Front: "hola", Source: "a book" },
    { note_type: "Three" }
  );
  assert.equal(note.cards.length, 2);
  const input = { ids: [note.id], note_type: "Basic" };
  const { cards_lost, fields_lost, moves, seen } = await preview(
    "notes.change-type",
    input,
    Moving
  );
  assert.equal(cards_lost, 1);
  assert.deepEqual(fields_lost, ["Source"]);
  assert.deepEqual(moves, [
    { from: "Front", to: "Front" },
    { from: "Back", to: "Back" },
  ]);
  const said = {
    ...input,
    cards_lost_now: cards_lost,
    fields_lost_now: fields_lost,
    moves_now: moves,
    seen,
  };
  assert.deepEqual(
    [
      await failureOf("notes.change-type", { ...said, cards_lost_now: 0 }),
      await failureOf("notes.change-type", { ...said, fields_lost_now: [] }),
      await failureOf("notes.change-type", { ...said, moves_now: [] }),
    ],
    ["NotWhatWasApproved", "NotWhatWasApproved", "NotWhatWasApproved"]
  );
  await anki.must("notes.change-type", said);
  const after = await read(note.id);
  assert.equal(after.cards.length, 1);
  assert.deepEqual(after.fields, { Back: "hello", Front: "hola" });
});

test("fields without a namesake move by their place, and lose nothing", async () => {
  await anki.must("note-types.create", {
    fields: ["Q", "A"],
    name: "QA",
    templates: [{ back: "{{A}}", front: "{{Q}}", name: "Card 1" }],
  });
  const note = await add({ Back: "hello", Front: "hola" });
  const { fields_lost, moves } = await preview(
    "notes.change-type",
    { ids: [note.id], note_type: "QA" },
    Moving
  );
  assert.deepEqual(fields_lost, []);
  assert.deepEqual(moves, [
    { from: "Front", to: "Q" },
    { from: "Back", to: "A" },
  ]);
});

test("notes of several types are not moved at once, since the first one's fields would be used for all", async () => {
  const basic = await add({ Front: "one" });
  const other = await add({ A: "2", Q: "two" }, { note_type: "QA" });
  assert.equal(
    await failureOf("notes.change-type.preview", {
      ids: [basic.id, other.id],
      note_type: "Cloze",
    }),
    "BadInput"
  );
});

test("a word changed in any field after the preview stops what the person read about", async () => {
  const note = await add({ Back: "hello", Front: "wildfox" });
  const ids = [note.id];
  const edit = { ids, replacement: "X", search: "secret" };
  const none = await preview("notes.find-replace", edit, Replacing);
  assert.equal(none.would_change, 0);
  const deletion = await preview("notes.delete", { ids }, WithCards);
  const forget = await preview("cards.forget", { ids: note.cards }, Selected);
  const type = await preview(
    "note-types.delete",
    { note_type: "QA" },
    WithCards
  );
  const [ofType] = Schema.decodeUnknownSync(
    Schema.Struct({ notes: Schema.Array(Noted) })
  )(await anki.must("notes.find", { query: "note:QA" })).notes;
  assert.ok(ofType !== undefined);
  // Only the back is rewritten: the ids, the counts and the first field are what they were.
  await anki.must("notes.update", {
    fields: { Back: "secret" },
    id: note.id,
  });
  await anki.must("notes.update", { fields: { A: "else" }, id: ofType.id });
  assert.deepEqual(
    [
      await failureOf("notes.find-replace", {
        ...edit,
        seen: none.seen,
        would_change_now: none.would_change,
      }),
      await failureOf("notes.delete", {
        cards_now: deletion.cards,
        ids,
        seen: deletion.seen,
      }),
      await failureOf("cards.forget", { ids: note.cards, seen: forget.seen }),
      await failureOf("note-types.delete", {
        cards_now: type.cards,
        note_type: "QA",
        seen: type.seen,
      }),
    ],
    Array.from({ length: 4 }, () => "NotWhatWasApproved")
  );
  const kept = await read(note.id);
  assert.equal(kept.fields.Back, "secret");
  // Read again, it is what the person approves; a number that is not Anki's own is not.
  const one = await preview("notes.find-replace", edit, Replacing);
  assert.equal(one.would_change, 1);
  const input = { ...edit, seen: one.seen, would_change_now: 0 };
  assert.equal(
    await failureOf("notes.find-replace", input),
    "NotWhatWasApproved"
  );
  await anki.must("notes.find-replace", { ...input, would_change_now: 1 });
  const after = await read(note.id);
  assert.equal(after.fields.Back, "X");
});

test("whether capitals count changes what is replaced, and the preview counts it so", async () => {
  const note = await add({ Back: "HOLA", Front: "case" });
  const edit = { ids: [note.id], replacement: "X", search: "hola" };
  const any = await preview("notes.find-replace", edit, Replacing);
  const same = await preview(
    "notes.find-replace",
    { ...edit, match_case: true },
    Replacing
  );
  assert.deepEqual([any.would_change, same.would_change], [1, 0]);
});

test("a deck is held to its cards, not only to how many there are", async () => {
  await anki.must("decks.create", { name: "Swap" });
  const first = await add({ Front: "stays" }, { deck: "Swap" });
  const second = await add({ Front: "comes in" });
  const { seen } = await preview("decks.delete", { deck: "Swap" }, Selected);
  assert.deepEqual(seen.examples, ["stays"]);
  const move = async (ids: readonly number[], deck: string) =>
    await anki.must("cards.move", { deck, dry_run: false, ids });
  await move(first.cards, "Default");
  await move(second.cards, "Swap");
  assert.equal(
    await failureOf("decks.delete", { deck: "Swap", seen, subdecks_now: [] }),
    "NotWhatWasApproved"
  );
  const there = await read(second.id);
  assert.equal(there.cards.length, 1);
});

test("a deck or a note type is named as Anki has it, so the person reads its own name", async () => {
  await anki.must("decks.create", { name: "Capital" });
  const op = "decks.delete.preview";
  const type = "note-types.delete.preview";
  assert.deepEqual(
    [
      await failureOf(op, { deck: "Capital" }),
      await failureOf(op, { deck: "capital" }),
      await failureOf(type, { note_type: "Basic" }),
      await failureOf(type, { note_type: "basic" }),
    ],
    [undefined, "NotFound", undefined, "NotFound"]
  );
});

test("a media file is held to what is in it", async () => {
  const put = async (text: string) =>
    await anki.must("media.add", {
      data: Buffer.from(text).toString("base64"),
      filename: "held.txt",
    });
  await put("one");
  const filenames = ["held.txt"];
  const Files = Schema.Struct({ selection: Schema.String });
  const { selection } = Schema.decodeUnknownSync(Files)(
    await anki.must("media.delete.preview", { filenames })
  );
  await anki.must("media.delete", {
    filenames,
    selection_now: selection,
    still_used_now: 0,
  });
  await put("two");
  assert.equal(
    await failureOf("media.delete", {
      filenames,
      selection_now: selection,
      still_used_now: 0,
    }),
    "NotWhatWasApproved"
  );
});

test("a preview counts each note once, refuses one that is not there, and names a picture", async () => {
  const picture = await add({ Front: '<img src="fox &amp; hen.jpg">' });
  const bare = await add({ Back: "only the back", Front: "<img src=x.png>" });
  const { seen } = await preview(
    "notes.delete",
    { ids: [picture.id, bare.id, picture.id] },
    WithCards
  );
  assert.equal(seen.matched, 2);
  assert.deepEqual(seen.examples, ["picture fox & hen.jpg", "only the back"]);
  assert.equal(
    await failureOf("notes.delete.preview", { ids: [picture.id, 1, 2] }),
    "NotFound"
  );
});

const renamed = async (from: string, to: string) =>
  await failureOf("tags.rename", { dry_run: false, from, to });

test("a rename never merges two tags, however the new name is written", async () => {
  await add({ Front: "accent" }, { tags: ["caf\u00E9"] });
  await add({ Front: "empty part" }, { tags: ["blank::q", "w::blank::z"] });
  const from = await add({ Front: "renamed" }, { tags: ["old", "old::part"] });
  const both = await add({ Front: "both" }, { tags: ["here", "there"] });
  assert.deepEqual(
    [
      await renamed("old", "cafe\u0301"),
      await renamed("old", "CAF\u00C9"),
      await renamed("old", "::q"),
      await renamed("old", "w::::z"),
      await renamed("here", "there"),
    ],
    Array.from({ length: 5 }, () => "BadInput")
  );
  const kept = await read(both.id);
  assert.deepEqual(kept.tags.toSorted(), ["here", "there"]);
  assert.equal(await renamed("old", "fresh"), undefined);
  const after = await read(from.id);
  assert.deepEqual(after.tags.toSorted(), ["fresh", "fresh::part"]);
});

afterAll(async () => {
  await anki.close();
  rmSync(root, { force: true, recursive: true });
});
