// The same worker can outlive state. The data file may be saved before the
// namespace reservation, and private deletes on older state leave nulls.
import assert from "node:assert/strict";

import { Effect, Option, Schema } from "effect";
import { memoryState, testLayer } from "iii-effect";
import type { MemoryState } from "iii-effect";
import { test } from "vitest";

import { makeStateJournal } from "../src/journal.ts";
import { slotsOf, tables } from "../src/records.ts";
import { withJournalScopes } from "../src/testing.ts";
import { field } from "./lost.ts";

const name = "test";
const base = "workflow.test";
const { attention, run } = slotsOf(base);
const slot = run("one");
const row = {
  id: "one",
  kind: "run",
  mode: "automatic",
  workflow: "Example",
} as const;

const journalOver = async (state: MemoryState, retryFor = 2000) =>
  await Effect.runPromise(
    makeStateJournal({
      base,
      flush: true,
      retryFor,
      timeout: "1 second",
      worker: name,
    }).pipe(Effect.provide(testLayer({ name, state })))
  );

test("the owner reclaims a scope after state loses the claim but keeps the journal", async () => {
  const disk = memoryState();
  let state = withJournalScopes(disk);
  const journal = await journalOver((id, payload) => state(id, payload));
  await Effect.runPromise(journal.create(tables.runs, slot, row));
  state = withJournalScopes(disk);
  assert.deepEqual(
    await Effect.runPromise(journal.list(tables.runs, attention)),
    [row]
  );
  await Effect.runPromise(journal.remove(slot));
  assert.deepEqual(
    await Effect.runPromise(journal.list(tables.runs, attention)),
    []
  );
});

test("legacy nulls are absent from untyped lists and can be written again", async () => {
  const disk = memoryState();
  const journal = await journalOver(
    withJournalScopes(disk, { keepNulls: true })
  );
  await Effect.runPromise(journal.create(tables.runs, slot, row));
  await Effect.runPromise(journal.remove(slot));
  assert.deepEqual(disk("state::list", { scope: attention })?.value, [null]);
  const raw = { codec: Schema.toCodecJson(Schema.Json) };
  assert.deepEqual(await Effect.runPromise(journal.list(raw, attention)), []);
  assert.ok(
    Option.isNone(
      await Effect.runPromise(journal.create(tables.runs, slot, row))
    )
  );
  assert.deepEqual(await Effect.runPromise(journal.list(raw, attention)), [
    row,
  ]);
});

test("a delete that loses its first comparison removes the changed record", async () => {
  const disk = memoryState();
  const state = withJournalScopes(disk);
  let changed = false;
  const journal = await journalOver((id, payload) => {
    if (
      !changed &&
      id === "test::state::compare-and-set" &&
      field(payload, "value") === null
    ) {
      changed = true;
      disk("state::set", { ...slot, value: { ...row, mode: "explicit" } });
    }
    return state(id, payload);
  });
  await Effect.runPromise(journal.create(tables.runs, slot, row));
  await Effect.runPromise(journal.remove(slot));
  assert.ok(changed);
  assert.deepEqual(
    await Effect.runPromise(journal.list(tables.runs, attention)),
    []
  );
});

test("a lost delete answer never erases a later wake", async () => {
  const disk = memoryState();
  const state = withJournalScopes(disk);
  const later = { ...row, mode: "explicit" };
  let lost = false;
  const journal = await journalOver((id, payload) => {
    const result = state(id, payload);
    if (
      !lost &&
      id === "test::state::compare-and-set" &&
      field(payload, "value") === null
    ) {
      lost = true;
      disk("state::set", { ...slot, value: later });
      return;
    }
    return result;
  });
  await Effect.runPromise(journal.create(tables.runs, slot, row));
  await Effect.runPromise(journal.remove(slot));
  assert.ok(lost);
  assert.deepEqual(
    await Effect.runPromise(journal.list(tables.runs, attention)),
    [later]
  );
});

for (const answer of [
  { swapped: true },
  { durable: false, swapped: true },
  { durable: true, swapped: true, volatile: true },
]) {
  test(`refuses a write without persistent storage: ${JSON.stringify(answer)}`, async () => {
    const state = withJournalScopes(memoryState());
    const journal = await journalOver(
      (id, payload) =>
        id === "test::state::compare-and-set"
          ? { value: answer }
          : state(id, payload),
      0
    );
    const result = await Effect.runPromise(
      Effect.result(journal.create(tables.runs, slot, row))
    );
    assert.ok(result._tag === "Failure");
    assert.equal(result.failure.code, "invalid_output");
  });
}
