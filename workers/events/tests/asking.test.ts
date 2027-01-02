import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";
import type { TestContext } from "vitest";

import {
  count,
  InvalidSearch,
  search,
  StoreUnavailable,
} from "../src/contracts.ts";
import { onLog, Recorder } from "../src/recorder.ts";
import { reading } from "../src/store.ts";
import {
  logRecord,
  NOON,
  openStore,
  runOn,
  temporaryFile,
  workerOn,
} from "./harness.ts";

const target = onLog("events::on-log");

// 300 shop events, one a second up to noon: every seventh a failure, three functions.
const shop = Array.from({ length: 300 }, (_, index) => {
  const fn = ["shop::buy", "shop::pay", "shop::ship"][index % 3];
  return [
    {
      action: fn,
      iii: { function: fn, worker: "shop" },
      order: {
        id: `ord-${index}`,
        tags: index % 2 === 0 ? ["gift", "rush"] : [],
      },
      outcome: index % 7 === 0 ? "failure" : "success",
      spanId: `s${index}`,
      traceId: `t${index}`,
    },
    NOON - (300 - index) * 1000,
  ] as const;
});

const stocked = (searchSeconds?: number) => (t: TestContext) => {
  const worker = workerOn(
    temporaryFile((remove) => {
      t.onTestFinished(remove);
    }),
    searchSeconds === undefined ? {} : { settings: { searchSeconds } }
  );
  const filled = Effect.gen(function* filling() {
    for (const [event, time] of shop) {
      yield* call(target, { input: logRecord(event, time) });
    }
    yield* (yield* Recorder).flush;
  });
  return { filled, worker };
};

/** A search's own wide event, as the worker named `by` would leave it. */
const searchEvent = (by: string, action: string) =>
  logRecord(
    {
      action,
      iii: { worker: by },
      search: { where: [{ equals: "ada@example.com" }] },
    },
    NOON - 1000
  );

test("an empty answer says what in the question may be why", async (t) => {
  const { filled, worker } = stocked()(t);
  const asked = [
    [
      { where: [{ equals: "ord-7", field: "order_id" }] },
      /no stored event has a field `order_id`; did you mean `order\.id`\?/u,
    ],
    [
      { where: [{ equals: "t7", field: "trace" }] },
      /did you mean `traceId`\?/u,
    ],
    [
      { where: [{ equals: "ord-7", field: "order" }] },
      /`order` is a group of fields, not a value: name one of `order\.id`, `order\.tags`/u,
    ],
    [
      { where: [{ atLeast: 5, field: "timestamp" }] },
      /an event's time is the window given with `from` and `to`/u,
    ],
    [
      { where: [{ equals: "x", field: "nothing.like.it" }] },
      /events::fields lists the fields that exist/u,
    ],
    [
      { where: [{ equals: "Failure", field: "outcome" }] },
      /`outcome` holds "failure", not "Failure": `equals` is case-sensitive/u,
    ],
    [
      { where: [{ equals: "ORD-7" }] },
      /`contains` matches part of a value and ignores case/u,
    ],
    [
      { to: "2026-12-01" },
      /outside what is stored: events from 2026-12-04T11:55:00\.000Z to 2026-12-04T11:59:59\.000Z/u,
    ],
  ] as const;
  const result = await runOn(
    worker,
    Effect.gen(function* asking() {
      yield* filled;
      return {
        found: yield* call(search, { where: [{ equals: "ord-7" }] }),
        missed: yield* Effect.all(asked.map(([input]) => call(search, input))),
        // Nothing wrong with the question: no hint is made up.
        plain: yield* call(search, {
          where: [{ equals: "nobody", field: "order.id" }],
        }),
      };
    })
  );
  assert.ok(result._tag === "Success");
  for (const [index, answer] of result.success.missed.entries()) {
    assert.deepEqual(answer.events, [], String(index));
    assert.match(answer.hints?.join("\n") ?? "", asked[index]?.[1] ?? /never/u);
  }
  assert.equal(result.success.found.hints, undefined);
  assert.equal(result.success.plain.hints, undefined);
  assert.deepEqual(result.success.plain.events, []);
});

test("a cursor is followed only by the search it came from; times are UTC and said back", async (t) => {
  const { filled, worker } = stocked()(t);
  const where = [{ equals: "failure", field: "outcome" }];
  const result = await runOn(
    worker,
    Effect.gen(function* asking() {
      yield* filled;
      const first = yield* call(search, { limit: 5, where });
      const next = first.next ?? "";
      return {
        first,
        foreign: yield* Effect.flip(
          call(search, {
            cursor: next,
            where: [{ equals: "success", field: "outcome" }],
          })
        ),
        garbage: yield* Effect.flip(call(search, { cursor: "abc", where })),
        second: yield* call(search, { cursor: next, limit: 5, where }),
        tooFar: yield* Effect.flip(call(search, { from: "300000000d" })),
        window: yield* call(search, {
          from: "2026-12-04T11:59",
          limit: 200,
          to: "2026-12-04 11:59:30",
        }),
      };
    })
  );
  assert.ok(result._tag === "Success");
  const { first, foreign, garbage, second, tooFar, window } = result.success;
  assert.equal(second.events.length, 5);
  assert.ok((second.events[0]?.time ?? "") < (first.events[4]?.time ?? ""));
  assert.ok(foreign instanceof InvalidSearch);
  assert.match(
    foreign.reason,
    /cursor belongs to a call with other conditions/u
  );
  assert.ok(garbage instanceof InvalidSearch);
  assert.match(garbage.reason, /cursor is not one this function gave/u);
  assert.ok(tooFar instanceof InvalidSearch);
  assert.match(tooFar.reason, /outside what can be stored/u);
  assert.deepEqual(window.window, {
    from: "2026-12-04T11:59:00.000Z",
    to: "2026-12-04T11:59:30.000Z",
  });
  assert.equal(window.events.length, 30);
  assert.equal(first.window, undefined);
});

test("counting says how many match and which values of a field they hold", async (t) => {
  const { filled, worker } = stocked()(t);
  const result = await runOn(
    worker,
    Effect.gen(function* counting() {
      yield* filled;
      return {
        all: yield* call(count, {}),
        byFunction: yield* call(count, {
          by: "iii.function",
          where: [{ equals: "failure", field: "outcome" }],
        }),
        // Read from the counts the recorder keeps: no event is looked at.
        byOutcome: yield* call(count, { by: "outcome" }),
        // A field with too many values to keep counts of is counted by reading.
        byOrder: yield* call(count, { by: "order.id" }),
        // A list counts once for each item.
        byTag: yield* call(count, {
          by: "order.tags",
          from: "2026-12-04T11:59:50",
        }),
        lastMinute: yield* call(count, { from: "2026-12-04T11:59:00Z" }),
        // One value of one field: counted in the index, with and without a window.
        failures: yield* call(count, {
          where: [{ equals: "failure", field: "outcome" }],
        }),
        failuresLastMinute: yield* call(count, {
          from: "2026-12-04T11:59:00Z",
          where: [{ equals: "failure", field: "outcome" }],
        }),
        missing: yield* call(count, { by: "outcom" }),
      };
    })
  );
  assert.ok(result._tag === "Success");
  const { all, byFunction, byOrder, byOutcome, byTag, lastMinute, missing } =
    result.success;
  assert.equal(all.events, 300);
  assert.equal(result.success.failures.events, 43);
  assert.equal(
    result.success.failures.countedBackTo,
    "2026-12-04T11:55:00.000Z"
  );
  // Indexes 245, 252, ... 294: eight failures in the last minute's sixty events.
  assert.equal(result.success.failuresLastMinute.events, 8);
  assert.equal(all.groups, undefined);
  assert.equal(byFunction.events, 43);
  assert.deepEqual(byFunction.groups, [
    { events: 15, value: "shop::buy" },
    { events: 14, value: "shop::pay" },
    { events: 14, value: "shop::ship" },
  ]);
  assert.equal(byFunction.otherGroups, 0);
  assert.deepEqual(byOutcome.groups, [
    { events: 257, value: "success" },
    { events: 43, value: "failure" },
  ]);
  assert.equal(byOrder.events, 300);
  assert.equal(byOrder.groups?.length, 50);
  assert.equal(byOrder.otherGroups, 250);
  assert.deepEqual(byTag.groups, [
    { events: 5, value: "gift" },
    { events: 5, value: "rush" },
  ]);
  assert.equal(byTag.events, 10);
  assert.equal(lastMinute.events, 60);
  assert.equal(lastMinute.window?.from, "2026-12-04T11:59:00.000Z");
  assert.equal(lastMinute.countedBackTo, "2026-12-04T11:59:00.000Z");
  assert.match(missing.hints?.[0] ?? "", /did you mean `outcome`\?/u);
});

test("a count that runs out of time says so, and its parts add up", async (t) => {
  const { filled, worker } = stocked(0)(t);
  const where = [{ exists: true, field: "order.id" }];
  const result = await runOn(
    worker,
    Effect.gen(function* counting() {
      yield* filled;
      const parts = [yield* call(count, { by: "outcome", where })];
      while (parts.at(-1)?.next !== undefined && parts.length < 100) {
        parts.push(
          yield* call(count, {
            by: "outcome",
            cursor: parts.at(-1)?.next ?? "",
            where,
          })
        );
      }
      return parts;
    })
  );
  assert.ok(result._tag === "Success");
  const parts = result.success;
  assert.equal(parts[0]?.stopped, "time");
  assert.ok(parts.length > 3);
  assert.equal(parts.at(-1)?.stopped, undefined);
  let events = 0;
  let failures = 0;
  for (const part of parts) {
    events += part.events;
    failures +=
      part.groups?.find(({ value }) => value === "failure")?.events ?? 0;
  }
  assert.equal(events, 300);
  assert.equal(failures, 43);
});

test("the worker's own events are not stored; everyone else's are", async (t) => {
  const worker = workerOn(
    temporaryFile((remove) => {
      t.onTestFinished(remove);
    })
  );
  const result = await runOn(
    worker,
    Effect.gen(function* delivering() {
      yield* call(target, {
        input: searchEvent("events", "events::search"),
      });
      yield* call(target, {
        input: searchEvent("events-other", "other::search"),
      });
      yield* call(target, {
        input: logRecord({ action: "x", service: "events" }, NOON - 500),
      });
      const recorder = yield* Recorder;
      yield* recorder.flush;
      return {
        counts: yield* recorder.counts,
        found: yield* call(search, { where: [{ contains: "ada@" }] }),
      };
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.found.events.map(({ action }) => action),
    ["other::search"]
  );
  assert.equal(result.success.counts.received, 3);
  assert.equal(result.success.counts.stored, 1);
  assert.equal(result.success.counts.skipped, 2);
});

test("under Compose, own events carry the container's name: those are skipped", async (t) => {
  // The engine knows the worker as `events` (III_WORKER_NAME), and iii-effect writes that name.
  const worker = workerOn(
    temporaryFile((remove) => {
      t.onTestFinished(remove);
    }),
    { own: "events" }
  );
  const result = await runOn(
    worker,
    Effect.gen(function* delivering() {
      yield* call(target, { input: searchEvent("events", "events::search") });
      yield* call(target, { input: searchEvent("reader", "reader::read") });
      const recorder = yield* Recorder;
      yield* recorder.flush;
      return {
        counts: yield* recorder.counts,
        found: yield* call(search, { where: [{ contains: "ada@" }] }),
      };
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.found.events.map(({ action }) => action),
    ["reader::read"]
  );
  assert.equal(result.success.counts.skipped, 1);
});

test("closing the recorder writes what still waits before the store closes", async (t) => {
  const file = temporaryFile((remove) => {
    t.onTestFinished(remove);
  });
  // Delivered and not flushed: the layer closes right after.
  const result = await runOn(
    workerOn(file),
    Effect.gen(function* delivering() {
      for (const [event, time] of shop.slice(0, 40)) {
        yield* call(target, { input: logRecord(event, time) });
      }
      return (yield* (yield* Recorder).counts).waiting;
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success, 40);
  const store = openStore(file);
  t.onTestFinished(store.close);
  assert.equal(store.writer.span().events, 40);
});

test("only what SQLite throws is the store being unavailable; a bug stays a bug", async (t) => {
  const closed = openStore(
    temporaryFile((remove) => {
      t.onTestFinished(remove);
    })
  );
  closed.close();
  const unavailable = await Effect.runPromiseExit(
    reading(() => closed.db.prepare("SELECT 1").get())
  );
  assert.ok(Exit.isFailure(unavailable));
  const failure = await Effect.runPromise(
    Effect.flip(reading(() => closed.db.prepare("SELECT 1").get()))
  );
  assert.ok(failure instanceof StoreUnavailable);
  const bug = await Effect.runPromiseExit(
    reading(() => {
      throw new TypeError("a bug in the worker");
    })
  );
  assert.ok(Exit.isFailure(bug));
  assert.match(String(bug.cause), /a bug in the worker/u);
  await assert.rejects(
    Effect.runPromise(
      Effect.flip(
        reading(() => {
          throw new TypeError("a bug in the worker");
        })
      )
    )
  );
});

test("a nonempty search and both count paths warn when the store starts later", async (t) => {
  const { filled, worker } = stocked()(t);
  const from = "2026-12-04T11:54:00Z";
  const where = [{ equals: "failure", field: "outcome" }];
  const result = await runOn(
    worker,
    Effect.gen(function* history() {
      const empty = yield* call(search, { from });
      yield* filled;
      return {
        empty,
        found: yield* call(search, { from, limit: 100, where }),
        indexed: yield* call(count, { from, where }),
        walked: yield* call(count, { from }),
        covered: yield* call(count, { from: "2026-12-04T11:55:00Z" }),
      };
    })
  );
  assert.ok(result._tag === "Success");
  const { empty, found, indexed, walked, covered } = result.success;
  assert.equal(found.searchedBackTo, found.retainedFrom);
  assert.equal(indexed.countedBackTo, indexed.retainedFrom);
  assert.equal(walked.countedBackTo, walked.retainedFrom);
  assert.equal(empty.retainedFrom, null);
  assert.equal(empty.incompleteHistory, true);
  assert.ok(found.events.length > 0);
  assert.equal(indexed.events, 43);
  assert.equal(walked.events, 300);
  for (const answer of [found, indexed, walked]) {
    assert.equal(answer.incompleteHistory, true);
    assert.equal(answer.retainedFrom, "2026-12-04T11:55:00.000Z");
  }
  assert.equal(covered.incompleteHistory, undefined);
});
