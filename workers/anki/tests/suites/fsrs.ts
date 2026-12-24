// What switching FSRS and fitting its parameters does to what it remembers of each card, on Anki's
// own library: what runs without asking gives every card back when it is taken back, and what does
// not is left to the function that asks, which says of how many.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { Schema } from "effect";
import { afterAll, test } from "vitest";

import { device, studied } from "../device.ts";

const root = mkdtempSync(path.join(tmpdir(), "anki-fsrs-"));

const Memory = Schema.Struct({
  cards: Schema.Array(
    Schema.Struct({
      difficulty: Schema.NullOr(Schema.Finite),
      id: Schema.Int,
      interval_days: Schema.Int,
      stability: Schema.NullOr(Schema.Finite),
    })
  ),
});
const Switching = Schema.Struct({
  cards: Schema.Int,
  cards_lost: Schema.Int,
});
const Fitting = Schema.Struct({
  cards: Schema.Int,
  decks: Schema.Int,
  params: Schema.Array(Schema.Finite),
  preset: Schema.String,
  reviews: Schema.Int,
});

/** A collection of forty studied cards and two others, opened; `elsewhere` as in device.ts. */
const opened = async (
  name: string,
  elsewhere: readonly number[] = [],
  rewrite: Parameters<typeof studied>[2] = "as_it_is"
) => {
  const folder = path.join(root, name);
  const ids = studied(folder, elsewhere, rewrite);
  const anki = await device();
  await anki.must("configure", { folder });
  const memory = async () =>
    Schema.decodeUnknownSync(Memory)(
      await anki.must("cards.find", { limit: 100, query: "deck:*" })
    ).cards;
  const failureOf = async (
    op: string,
    args: Parameters<typeof anki.ask>[1]
  ) => {
    const { failure } = await anki.ask(op, args);
    return failure?._tag;
  };
  const previewed = async (enabled: boolean) =>
    Schema.decodeUnknownSync(Switching)(
      await anki.must("fsrs.switch.preview", { enabled })
    );
  const switched = async (enabled: boolean) => {
    const said = await previewed(enabled);
    await anki.must("fsrs.switch", {
      cards_lost_now: said.cards_lost,
      cards_now: said.cards,
      enabled,
    });
    return said;
  };
  return { ...anki, failureOf, ids, memory, previewed, switched };
};

test("switching FSRS on runs where switching it off gives every card back; off is left to what asks", async () => {
  const anki = await opened("whole");
  const before = await anki.memory();
  assert.ok(before.every(({ stability }) => stability === null));
  await anki.must("fsrs.set", { enabled: true });
  const on = await anki.memory();
  assert.equal(on.filter(({ stability }) => stability !== null).length, 40);
  assert.equal(
    await anki.failureOf("fsrs.set", { enabled: false }),
    "AsksFirst"
  );
  assert.deepEqual(await anki.memory(), on);
  // What it is already changes nothing, so it needs no one.
  await anki.must("fsrs.set", { enabled: true });
  assert.deepEqual(await anki.switched(false), { cards: 40, cards_lost: 0 });
  assert.deepEqual(await anki.memory(), before);
  await anki.must("fsrs.set", { enabled: true });
  assert.deepEqual(await anki.memory(), on);
  await anki.close();
});

test("a card FSRS cannot work out again is counted as lost, and is; one without any entry keeps its memory", async () => {
  const first = await opened("part");
  await first.must("fsrs.set", { enabled: true });
  const [one, two] = first.ids;
  const [manual, untouched] = first.ids.slice(40);
  assert.ok(one !== undefined && two !== undefined);
  assert.ok(manual !== undefined && untouched !== undefined);
  await first.close();
  // Another device, with more of their history, gave four cards a memory of its own.
  const there = [one, two, manual, untouched];
  const anki = await opened("part", there);
  const before = await anki.memory();
  const wrong = { cards_lost_now: 0, cards_now: 41, enabled: false };
  assert.equal(
    await anki.failureOf("fsrs.switch", wrong),
    "NotWhatWasApproved"
  );
  assert.deepEqual(await anki.memory(), before);
  assert.deepEqual(await anki.switched(false), { cards: 41, cards_lost: 3 });
  await anki.must("fsrs.set", { enabled: true });
  const after = await anki.memory();
  const lost = after.flatMap((card, at) =>
    card.stability === before[at]?.stability ? [] : [card.id]
  );
  assert.deepEqual(new Set(lost), new Set([one, two, manual]));
  const nowOf = (id: number) => after.find((card) => card.id === id)?.stability;
  assert.equal(nowOf(manual), null);
  assert.equal(nowOf(untouched), 55.5);
  await anki.switched(false);
  await anki.close();
  // Off, and such a memory came with a sync: switching on would overwrite it.
  const later = await opened("part", there);
  assert.equal(
    await later.failureOf("fsrs.set", { enabled: true }),
    "AsksFirst"
  );
  const on = await later.previewed(true);
  assert.equal(on.cards_lost, 3);
  await later.close();
});

test("a card comes back unchanged however its data is written: empty, or in another order", async () => {
  const old = await opened("old", [], "emptied");
  assert.deepEqual(await old.previewed(true), { cards: 40, cards_lost: 0 });
  // Nothing would be lost, so it needs no one.
  await old.must("fsrs.set", { enabled: true });
  await old.close();
  const other = await opened("old", [], "turned_round");
  assert.deepEqual(await other.previewed(false), { cards: 40, cards_lost: 0 });
  await other.close();
});

test("only a card that gets another memory counts as lost, not one that differs in its last digits", async () => {
  const first = await opened("digits");
  await first.must("fsrs.set", { enabled: true });
  await first.close();
  const lostAfter = async (...how: [number[], ("higher" | "shortened")?]) => {
    const anki = await opened("digits", ...how);
    const { cards_lost } = await anki.previewed(false);
    await anki.close();
    return cards_lost;
  };
  // As Anki 25.02 stored them: no decay, three digits.
  assert.equal(await lostAfter([], "shortened"), 0);
  // Five of them with a memory from another device: those five, and no other.
  assert.equal(await lostAfter(first.ids.slice(0, 5), "shortened"), 5);
  await rm(path.join(root, "digits"), { recursive: true });
  const again = await opened("digits");
  await again.must("fsrs.set", { enabled: true });
  await again.close();
  assert.equal(await lostAfter([], "higher"), 5);
});

test("a card answered with FSRS on comes back, though Anki works it out to other last digits", async () => {
  const first = await opened("answered");
  await first.must("fsrs.set", { enabled: true });
  await first.close();
  const anki = await opened("answered", [], "answered");
  const before = await anki.memory();
  assert.deepEqual(await anki.switched(false), { cards: 40, cards_lost: 0 });
  await anki.must("fsrs.set", { enabled: true });
  const after = await anki.memory();
  const moved = after.filter(
    ({ stability }, at) => stability !== before[at]?.stability
  );
  assert.ok(moved.length > 0, "no last digit differs, so this shows nothing");
  await anki.close();
});

test("fitting the parameters is held to what the preview said, and saves exactly those", async () => {
  const anki = await opened("fit");
  await anki.must("fsrs.set", { enabled: true });
  const fitted = async () =>
    Schema.decodeUnknownSync(Fitting)(
      await anki.must("fsrs.optimize.preview", { deck: "Default" })
    );
  const said = await fitted();
  assert.deepEqual(await fitted(), said);
  assert.equal(said.preset, "Default");
  assert.equal(said.decks, 1);
  assert.equal(said.params.length, 21);
  const before = await anki.memory();
  const input = {
    cards_now: said.cards,
    deck: "Default",
    decks_now: said.decks,
    params_now: said.params,
    preset_now: said.preset,
    reviews_now: said.reviews,
  };
  // Another deck shares the options since: more cards than the person read about.
  assert.equal(
    await anki.failureOf("fsrs.optimize", { ...input, decks_now: 2 }),
    "NotWhatWasApproved"
  );
  assert.equal(
    await anki.failureOf("fsrs.optimize", {
      ...input,
      params_now: said.params.toReversed(),
    }),
    "NotWhatWasApproved"
  );
  assert.deepEqual(await anki.memory(), before);
  const saved = Schema.decodeUnknownSync(
    Schema.Struct({ params: Schema.Array(Schema.Finite) })
  )(await anki.must("fsrs.optimize", input));
  assert.deepEqual(saved.params, said.params);
  const after = await anki.memory();
  const changed = after.filter(
    (card, at) => card.stability !== before[at]?.stability
  );
  assert.equal(changed.length, said.cards);
  // Neither the switch nor the parameters move a card's schedule.
  assert.deepEqual(
    after.map((card) => card.interval_days),
    before.map((card) => card.interval_days)
  );
  await anki.close();
});

afterAll(() => {
  rmSync(root, { force: true, recursive: true });
});
