import assert from "node:assert/strict";
import { test } from "node:test";

import { eventIdOf } from "../src/followed.ts";
import { reached, release, signals, world } from "./look-world.ts";
import type { World, Write } from "./look-world.ts";
import { ROOM } from "./stand-in.ts";

// How a look claims and settles each try: one claim by compare-and-set immediately before each
// raise, a look stopped in its middle, copies that overlap, writes that conflict or fail, a record
// that cannot be read. Looks that must be caught in their middle wait on signals, never on time.

/** A look stopped while its first raise is in flight, as by a worker that stops. */
const stoppedInItsRaise = async (w: World) => {
  const raise = signals();
  const look = w.start({ answer: "hangs", raise });
  await reached(raise);
  await look.stop();
};

/** A write that gives a try back: some event waits with fewer attempts than the write expected. */
const givesBack = ({ expected, value }: Write) =>
  value.waiting.some(
    (each) =>
      expected !== undefined &&
      expected.waiting.some(
        (before) =>
          before.event_id === each.event_id && before.attempts > each.attempts
      )
  );

await test("looks stopped in their first raise count only the event in flight, and give up no event they never raised", async () => {
  const w = world({ mostWaiting: 100, raiseAttempts: 3 });
  await w.look();
  w.arrive(3);
  await stoppedInItsRaise(w);
  await stoppedInItsRaise(w);
  await stoppedInItsRaise(w);
  assert.deepEqual(await w.attempts(), ["n0:3", "n1:0", "n2:0"]);

  const next = await w.look();
  assert.deepEqual(next.given_up, [eventIdOf(ROOM, "n0")]);
  assert.deepEqual([next.raised, next.waiting], [2, 0]);
  assert.deepEqual(
    w.handed.map((each) => each.message_id),
    ["n1", "n2"]
  );
  // Every event given up was raised first.
  assert.deepEqual(w.raisedIds, ["n0", "n0", "n0", "n1", "n2"]);
});

await test("a look stopped in its raise keeps the try it claimed and leaves the events it did not reach untouched", async () => {
  const w = world({ mostWaiting: 100, raiseAttempts: 3 });
  await w.look();
  w.arrive(3);
  await stoppedInItsRaise(w);
  assert.deepEqual(await w.attempts(), ["n0:1", "n1:0", "n2:0"]);
  assert.deepEqual(w.raisedIds, ["n0"]);

  const next = await w.look();
  assert.deepEqual([next.raised, next.waiting, next.codes], [3, 0, []]);
});

await test("a look raises at most raisesPerLook events, oldest first, and leaves the rest waiting and unclaimed", async () => {
  const w = world({ mostWaiting: 100, raiseAttempts: 3, raisesPerLook: 2 });
  await w.look();
  w.arrive(5);
  const first = await w.look();
  assert.deepEqual([first.new, first.raised, first.waiting], [5, 2, 3]);
  assert.deepEqual(await w.attempts(), ["n2:0", "n3:0", "n4:0"]);
  const rest = [await w.look(), await w.look()];
  assert.deepEqual(
    rest.map(({ raised, waiting }) => [raised, waiting]),
    [
      [2, 1],
      [1, 0],
    ]
  );
  assert.deepEqual(
    w.handed.map((each) => each.message_id),
    ["n0", "n1", "n2", "n3", "n4"]
  );
});

await test("a failed raise leaves only that event waiting, and the look goes on to the next", async () => {
  const w = world({ mostWaiting: 100, raiseAttempts: 3 });
  await w.look();
  w.arrive(2);
  const look = await w.look({
    answers: (id) => (id === "n0" ? "may_have" : "takes"),
  });
  assert.deepEqual(
    [look.codes, look.raised, look.waiting],
    [["not_raised"], 1, 1]
  );
  assert.deepEqual(
    w.handed.map((each) => each.message_id),
    ["n1"]
  );
  assert.deepEqual(await w.attempts(), ["n0:1"]);
});

await test("a write that loses its compare ends the look; the next look reads the record again and raises", async () => {
  const w = world({ mostWaiting: 100, raiseAttempts: 3 });
  await w.look();
  w.arrive(1);
  const before = await w.stored();
  const tried: Write[] = [];
  const lost = await w.look({
    writes: (write) => {
      tried.push(write);
      return "conflicts";
    },
  });
  assert.deepEqual(lost.codes, ["record_conflict"]);
  assert.deepEqual([lost.new, lost.raised], [0, 0]);
  // One compare, and nothing read again or raised within the look.
  assert.equal(tried.length, 1);
  assert.deepEqual(w.raisedIds, []);
  assert.deepEqual(await w.stored(), before);

  const next = await w.look();
  assert.deepEqual([next.new, next.raised, next.codes], [1, 1, []]);
  assert.deepEqual(
    w.handed.map((each) => each.message_id),
    ["n0"]
  );
});

await test("a record that cannot be read is replaced by a starting point from now, and the look says so once", async () => {
  const w = world({ mostWaiting: 100, raiseAttempts: 3 });
  await w.overwrite({ cursor: 7, seq: 4, version: 1 });
  const replaced = await w.look();
  assert.deepEqual(
    [replaced.codes, replaced.first, replaced.raised],
    [["record_unreadable"], true, 0]
  );
  // The new record counts on from the one it replaced.
  const { seq } = await w.record();
  assert.equal(seq, 5);

  w.arrive(1);
  const next = await w.look();
  assert.deepEqual([next.codes, next.raised], [[], 1]);

  await w.overwrite("not a record");
  const again = await w.look();
  assert.deepEqual(again.codes, ["record_unreadable"]);
  const restarted = await w.record();
  assert.equal(restarted.seq, 1);
});

await test("a record written before seq was kept is read as it is stored, and the look goes on from it", async () => {
  const w = world({ mostWaiting: 100, raiseAttempts: 3 });
  await w.look();
  w.arrive(1);
  await w.look({ answer: "refuses" });
  const { seq: _seq, ...older } = await w.record();
  await w.overwrite(older);
  const next = await w.look();
  assert.deepEqual([next.codes, next.raised, next.waiting], [[], 1, 0]);
  // Counted on from 0: the claim, then the raise settled.
  const after = await w.record();
  assert.equal(after.seq, 2);
});

await test("two copies: a give-back that meets the other copy's claim conflicts, so that claim still counts", async () => {
  const w = world({ mostWaiting: 100, raiseAttempts: 5 });
  await w.look();
  w.arrive(1);
  // The first copy claims and its raise is held; the second claims and its raise times out.
  const raise = signals();
  const one = w.start({ answer: "held_refuses", raise });
  await reached(raise);
  const two = await w.look({ answer: "may_have" });
  assert.deepEqual(two.codes, ["not_raised"]);
  assert.deepEqual(await w.attempts(), ["n0:2"]);
  // The first raise is refused; its give-back expects the record that copy wrote, and finds another.
  release(raise);
  const refused = await one.ended();
  assert.deepEqual(refused.codes, ["not_raised", "record_conflict"]);
  assert.deepEqual(await w.attempts(), ["n0:2"]);
});

await test("a copy that read the record before another copy's writes never wins a compare, even when the content came back the same", async () => {
  const w = world({ mostWaiting: 100, raiseAttempts: 5 });
  await w.look();
  w.arrive(1);
  w.hub.answer = "refuses";
  await w.look();
  const before = await w.record();
  assert.deepEqual(await w.attempts(), ["n0:0"]);
  // The first copy read the record and its first write, a claim, is held.
  const write = signals();
  const one = w.start({ answer: "takes", holdFirstWrite: write });
  await reached(write);
  // The second claims, is refused, and gives the try back: the same content, written twice more.
  await w.look({ answer: "refuses" });
  const after = await w.record();
  assert.deepEqual(
    { ...after, seq: before.seq },
    { ...before, seq: before.seq }
  );
  assert.equal(after.seq, before.seq + 2);
  release(write);
  const stale = await one.ended();
  assert.deepEqual([stale.codes, stale.raised], [["record_conflict"], 0]);
  assert.deepEqual(w.handed, []);
});

await test("a refused raise whose give-back cannot be written loses nothing: the count stays high and the next look raises", async () => {
  const w = world({ mostWaiting: 100, raiseAttempts: 5 });
  await w.look();
  w.arrive(2);
  const failed = await w.look({
    answer: "refuses",
    writes: (write) => (givesBack(write) ? "fails" : "proceeds"),
  });
  assert.deepEqual(failed.codes, ["not_raised", "record_failed"]);
  // The look stopped at the write it could not make, before the next event's claim and raise.
  assert.deepEqual(w.raisedIds, ["n0"]);
  assert.deepEqual(await w.attempts(), ["n0:1", "n1:0"]);

  const next = await w.look();
  assert.deepEqual([next.raised, next.waiting, next.given_up], [2, 0, []]);
  assert.deepEqual(
    w.handed.map((each) => each.message_id),
    ["n0", "n1"]
  );
});
