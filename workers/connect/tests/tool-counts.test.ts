// The day's count of tool calls: per service, account and tool, by the service's own day, as the
// service counts them, kept across restarts, and no call sent past the day's limit.
import "iii-effect/private";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";

import { Effect, Exit, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { memoryState, testLayer, waitFor } from "iii-effect";
import type { MemoryState } from "iii-effect";
import { stateGet, stateSet } from "iii-effect/state";
import { test } from "vitest";

import { toolReply } from "../src/testing/tool-server.ts";
import { dayAt, ToolCounts, toolCountsLive } from "../src/tool-counts.ts";
import { ACCOUNT, notes, PRIVATE, world } from "./tool-world.ts";

const SLOT = { key: "notes", scope: "connect.tool-calls" };
const ID = "00000000-0000-4000-8000-000000000001";
const PACIFIC = { time_zone: "America/Los_Angeles" };

const Kept = Schema.Struct({
  accounts: Schema.Record(
    Schema.String,
    Schema.Record(Schema.String, Schema.Int)
  ),
  day: Schema.String,
});
const keptIn = (state: MemoryState) => {
  const value = state(stateGet.id, SLOT)?.value;
  return value === null ? undefined : Schema.decodeUnknownSync(Kept)(value);
};

const today = () => dayAt(Date.now(), PACIFIC).date;

/** Asks each of these in turn, in one connect, and waits until the store holds `counted`. */
const ask = async (
  state: MemoryState,
  calls: readonly ("search" | "send")[],
  counted: Record<string, number>
) => {
  const connect = world({
    answer: ({ tool }) =>
      tool === "search"
        ? toolReply.answers({ found: [] })
        : toolReply.answers({ id: "m1" }),
    state,
  });
  return await Effect.runPromise(
    connect.provided(
      Effect.gen(function* askAll() {
        const ends = yield* Effect.forEach([...calls], (tool) =>
          Effect.exit(
            connect.ask(tool, tool === "search" ? { query: "a" } : { id: "d1" })
          )
        );
        yield* waitFor("the count to be kept", () =>
          isDeepStrictEqual({ ...keptIn(state)?.accounts[ID] }, counted)
        );
        return { ends, sent: connect.server.seen.length };
      })
    )
  );
};

const at = (iso: string) => dayAt(Date.parse(iso), PACIFIC);

test("the service's day starts at its own midnight, summer and winter", () => {
  assert.deepEqual(at("2026-12-25T07:59:59Z"), {
    date: "2026-12-24",
    renewsAt: "2026-12-25T08:00:00.000Z",
  });
  assert.equal(at("2026-12-25T08:00:00Z").date, "2026-12-25");
  // The clocks change on 14 March 2027: that day has 23 hours.
  assert.deepEqual(at("2027-03-14T08:00:00Z"), {
    date: "2027-03-14",
    renewsAt: "2027-03-15T07:00:00.000Z",
  });
});

test("calls count as the service counts them, across a restart, as numbers alone", async () => {
  const state = memoryState();
  await ask(state, ["search", "send"], { search: 10, send: 1 });
  await ask(state, ["send"], { search: 10, send: 2 });
  assert.equal(keptIn(state)?.day, today());
  const text = JSON.stringify(keptIn(state));
  for (const words of [...PRIVATE, ACCOUNT, "d1"]) {
    assert.ok(!text.includes(words), words);
  }
});

test("another day's count is over", async () => {
  const state = memoryState();
  state(stateSet.id, {
    ...SLOT,
    value: { accounts: { [ID]: { search: 40 } }, day: "2026-01-01" },
  });
  await ask(state, ["send"], { send: 1 });
});

test("past the day's limit of all accounts together nothing is sent, and nothing was done", async () => {
  const state = memoryState();
  state(stateSet.id, {
    ...SLOT,
    value: {
      accounts: { other: { send: 29 }, [ID]: { send: 1 } },
      day: today(),
    },
  });
  // 30 of 40 are gone: one search of 10 fits, and then not even one send.
  const { ends, sent } = await ask(state, ["search", "send"], {
    search: 10,
    send: 1,
  });
  assert.equal(sent, 1);
  const last = ends.at(-1);
  assert.ok(last !== undefined && Exit.isFailure(last));
  const [reason] = last.cause.reasons;
  assert.ok(reason?._tag === "Fail" && reason.error._tag === "ToolRefused");
  assert.equal(reason.error.by, "limit");
  assert.equal(reason.error.may_have_run, undefined);
  assert.equal(reason.error.renews_at, dayAt(Date.now(), PACIFIC).renewsAt);
});

test("a connect that runs past the service's midnight counts the new day from nothing", async () => {
  const start = Date.parse("2026-12-25T07:59:00Z");
  const totals = await Effect.runPromise(
    Effect.gen(function* overMidnight() {
      yield* TestClock.setTime(start);
      const counts = yield* ToolCounts;
      const account = { account_id: ID };
      yield* counts.add(notes, account, "search");
      const before = yield* counts.today(notes);
      yield* TestClock.adjust("2 minutes");
      const after = yield* counts.today(notes);
      yield* counts.add(notes, account, "send");
      const next = yield* counts.today(notes);
      return [before, after, next].map(({ date, total }) => ({ date, total }));
    }).pipe(
      Effect.provide(
        toolCountsLive.pipe(
          Layer.provideMerge(testLayer({ state: memoryState() })),
          Layer.provideMerge(TestClock.layer())
        )
      ),
      Effect.scoped
    )
  );
  assert.deepEqual(totals, [
    { date: "2026-12-24", total: 10 },
    { date: "2026-12-25", total: 0 },
    { date: "2026-12-25", total: 1 },
  ]);
});
