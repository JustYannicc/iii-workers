import assert from "node:assert/strict";

import { Effect } from "effect";
import { call, CallFailed } from "iii-effect";
import { test, vi } from "vitest";

import {
  fields,
  InvalidSearch,
  search,
  session,
  status,
  StoreUnavailable,
} from "../src/contracts.ts";
import { onLog, Recorder } from "../src/recorder.ts";
import {
  logRecord,
  NOON,
  runOn,
  temporaryFile,
  workerOn,
  workerWithoutRecorder,
} from "./harness.ts";

const target = onLog("events::on-log");

test("a redacted search failure with no detail withholds the invalid time", async (t) => {
  const file = temporaryFile((remove) => {
    t.onTestFinished(remove);
  });
  vi.stubEnv("III_EFFECT_FAILURE_WIRE_MODE", "redacted");
  try {
    const result = await runOn(
      workerOn(file),
      call(search, { from: "synthetic-slot" })
    );
    assert.ok(
      result._tag === "Failure" && result.failure instanceof CallFailed
    );
    assert.equal(result.failure.code, "redacted_failure");
    assert.match(result.failure.message, /InvalidSearch/u);
    assert.equal(result.failure.message.includes("synthetic-slot"), false);
  } finally {
    vi.unstubAllEnvs();
  }
});

/** Deliver events as the engine's observer does, then let the recorder write them. */
const deliver = (
  events: readonly (readonly [Record<string, unknown>, number])[]
) =>
  Effect.gen(function* delivering() {
    for (const [event, time] of events) {
      yield* call(target, { input: logRecord(event, time) });
    }
    yield* (yield* Recorder).flush;
  });

// A purchase that went through two functions and touched a chat session, which then ended.
const TRACE = "0af7651916cd43dd8448eb211c80319c";
const purchase: (readonly [Record<string, unknown>, number])[] = [
  [
    {
      action: "shop::pay",
      durationMs: 120,
      iii: { function: "shop::pay", worker: "pay" },
      order: { id: 1042, total: 59.9 },
      outcome: "failure",
      error: { message: "card declined", name: "Declined" },
      session: { thread: { id: "sess-1", key: "chat-9", trace: "aaaa" } },
      spanId: "b7ad6b7169203331",
      traceId: TRACE,
    },
    NOON - 60_000,
  ],
  [
    {
      action: "shop::buy",
      customer: { email: "ada@example.com", password: "hunter2" },
      durationMs: 6400,
      iii: { function: "shop::buy", worker: "shop" },
      order: { id: "1042" },
      outcome: "failure",
      session: { thread: { id: "sess-1", key: "chat-9", trace: "aaaa" } },
      spanId: "00f067aa0ba902b7",
      traceId: TRACE,
    },
    NOON - 59_000,
  ],
  [
    {
      action: "shop::buy",
      iii: { function: "shop::buy", worker: "shop" },
      order: { id: 2000 },
      outcome: "success",
      spanId: "1111111111111111",
      traceId: "ffffffffffffffffffffffffffffffff",
    },
    NOON - 30_000,
  ],
  [
    {
      action: "thread",
      iii: { worker: "chat" },
      outcome: "success",
      session: {
        end: "closed",
        id: "sess-1",
        invocations: ["i1", "i2"],
        key: "chat-9",
        name: "thread",
        traces: [TRACE],
      },
      spanId: "2222222222222222",
      traceId: "aaaa",
    },
    NOON - 10_000,
  ],
];

test("an order number alone finds both events of the purchase, each with its trace", async (t) => {
  const worker = workerOn(
    temporaryFile((remove) => {
      t.onTestFinished(remove);
    })
  );
  const result = await runOn(
    worker,
    deliver(purchase).pipe(
      Effect.andThen(call(search, { where: [{ equals: "1042" }] }))
    )
  );
  assert.ok(result._tag === "Success");
  const found = result.success;
  assert.deepEqual(
    found.events.map(({ action, time, trace, worker: by }) => [
      action,
      by,
      trace,
      time,
    ]),
    [
      ["shop::buy", "shop", TRACE, "2026-12-04T11:59:01.000Z"],
      ["shop::pay", "pay", TRACE, "2026-12-04T11:59:00.000Z"],
    ]
  );
  assert.equal(found.next, undefined);
  assert.equal(found.stopped, undefined);
  // The whole event comes back, without what is never stored.
  assert.deepEqual(found.events[0]?.event.customer, {
    email: "ada@example.com",
  });
  assert.deepEqual(found.events[0]?.sessions, [
    { id: "sess-1", key: "chat-9", name: "thread", own: false },
  ]);
});

test("conditions, a time window and select combine; next continues", async (t) => {
  const worker = workerOn(
    temporaryFile((remove) => {
      t.onTestFinished(remove);
    })
  );
  const result = await runOn(
    worker,
    Effect.gen(function* searching() {
      yield* deliver(purchase);
      const slow = yield* call(search, {
        from: "2026-12-04T10:00:00Z",
        select: ["order", "error.message"],
        to: "2026-12-04T12:00:00Z",
        where: [
          { equals: "failure", field: "outcome" },
          { atLeast: 100, field: "durationMs" },
          { contains: "SHOP::", field: "iii.function" },
          { exists: true, field: "order.id" },
        ],
      });
      const first = yield* call(search, { limit: 1 });
      const second = yield* call(search, {
        cursor: first.next ?? "",
        limit: 1,
      });
      const window = yield* call(search, {
        from: "2026-12-04T11:59:30Z",
        to: "2026-12-04T11:59:45Z",
      });
      return { first, second, slow, window };
    })
  );
  assert.ok(result._tag === "Success");
  const { first, second, slow, window } = result.success;
  assert.deepEqual(
    slow.events.map(({ event }) => event),
    [
      { order: { id: "1042" } },
      { error: { message: "card declined" }, order: { id: 1042, total: 59.9 } },
    ]
  );
  assert.equal(slow.searchedBackTo, "2026-12-04T11:59:00.000Z");
  assert.equal(first.stopped, "limit");
  assert.equal(first.events[0]?.action, "thread");
  assert.equal(second.events[0]?.event.order !== undefined, true);
  assert.deepEqual(
    window.events.map(({ event }) => event.order),
    [{ id: 2000 }]
  );
});

test("a search that cannot be answered says what to change", async (t) => {
  const worker = workerOn(
    temporaryFile((remove) => {
      t.onTestFinished(remove);
    })
  );
  const reasons: [
    Parameters<typeof call<typeof search.input.Type, unknown, unknown>>[1],
    RegExp,
  ][] = [
    [{ where: [{ field: "order.id" }] }, /where\[0\]: give at least one of/u],
    [
      { where: [{ equals: 1 }, { atLeast: 5 }] },
      /where\[1\]: .* need a field/u,
    ],
    [{ where: [{ exists: true }] }, /need a field/u],
    [
      { where: [{ atLeast: 9, atMost: 1, field: "n" }] },
      /atLeast is above atMost/u,
    ],
    [{ where: [{ contains: "" }] }, /contains is empty/u],
    [{ where: [{ equals: "x", field: " " }] }, /field is empty/u],
    [{ from: "yesterday" }, /from: "yesterday" is neither/u],
    [{ from: "1h", to: "2h" }, /from is not before to/u],
    [{ cursor: "not a cursor!" }, /cursor is not one this function gave/u],
  ];
  const result = await runOn(
    worker,
    Effect.gen(function* asking() {
      yield* deliver(purchase);
      return yield* Effect.all(
        reasons.map(([input]) => Effect.flip(call(search, input)))
      );
    })
  );
  assert.ok(result._tag === "Success");
  for (const [index, failure] of result.success.entries()) {
    assert.ok(failure instanceof InvalidSearch, String(index));
    assert.match(failure.reason, reasons[index]?.[1] ?? /never/u);
  }
});

test("a session is reached from its invocations and they from it", async (t) => {
  const worker = workerOn(
    temporaryFile((remove) => {
      t.onTestFinished(remove);
    })
  );
  const result = await runOn(
    worker,
    Effect.gen(function* following() {
      yield* deliver(purchase.slice(0, 3));
      const open = yield* call(session, { id: "sess-1" });
      const page = yield* call(session, { id: "sess-1", limit: 1 });
      const older = yield* call(session, {
        id: "sess-1",
        cursor: page.next ?? "",
        limit: 1,
      });
      yield* deliver(purchase.slice(3));
      const ended = yield* call(session, { id: "sess-1" });
      const fromTrace = yield* call(search, {
        where: [{ equals: TRACE, field: "session.traces" }],
      });
      const none = yield* call(session, { id: "sess-2" });
      // The worker's own events of these lookups are stored too, and are not part of the session.
      yield* deliver([
        [
          {
            action: "events::session",
            lookup: { session: "sess-1" },
            session: { id: "sess-1" },
            spanId: "3333333333333333",
          },
          NOON - 5000,
        ],
      ]);
      const again = yield* call(session, { id: "sess-1" });
      return { again, ended, fromTrace, none, open, older, page };
    })
  );
  assert.ok(result._tag === "Success");
  const { again, ended, fromTrace, none, open, older, page } = result.success;
  assert.deepEqual(again, ended);
  assert.deepEqual(
    [...older.invocations, ...page.invocations],
    open.invocations
  );
  // While it is open the session has no event of its own yet.
  assert.equal(open.session, undefined);
  assert.equal(open.invocations.length, 2);
  assert.equal(ended.session?.action, "thread");
  assert.deepEqual(ended.session?.sessions, [
    { id: "sess-1", key: "chat-9", name: "thread", own: true },
  ]);
  // Oldest first.
  assert.deepEqual(
    ended.invocations.map(({ action }) => action),
    ["shop::pay", "shop::buy"]
  );
  // From a trace to the session that lists it.
  assert.equal(fromTrace.events[0]?.sessions?.[0]?.id, "sess-1");
  // An id nothing belongs to is said to be one, not answered with silence.
  assert.deepEqual(none.invocations, []);
  assert.match(none.hints?.[0] ?? "", /no stored event belongs to a session/u);
});

test("fields and status say what is stored and what the recorder did", async (t) => {
  const worker = workerOn(
    temporaryFile((remove) => {
      t.onTestFinished(remove);
    })
  );
  const result = await runOn(
    worker,
    Effect.gen(function* looking() {
      yield* deliver(purchase);
      yield* call(target, { input: { attributes: {}, body: "a log line" } });
      return {
        fields: yield* call(fields, { matching: "order", values: 3 }),
        status: yield* call(status, {}),
      };
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.fields, {
    events: 4,
    fields: [
      {
        example: 2000,
        field: "order.id",
        kind: "mixed",
        manyValues: false,
        stored: 3,
        values: [
          { events: 1, value: 1042 },
          { events: 1, value: 2000 },
          { events: 1, value: "1042" },
        ],
      },
      {
        example: 59.9,
        field: "order.total",
        kind: "number",
        manyValues: false,
        stored: 1,
        values: [{ events: 1, value: 59.9 }],
      },
    ],
    more: false,
    newest: "2026-12-04T11:59:50.000Z",
    oldest: "2026-12-04T11:59:00.000Z",
  });
  const { limits, recorder, stored } = result.success.status;
  assert.deepEqual(limits, { megabytes: 2048, retentionDays: 30 });
  assert.equal(stored.events, 4);
  assert.ok(stored.megabytes > 0);
  assert.equal(recorder?.received, 5);
  assert.equal(recorder?.stored, 4);
  assert.equal(recorder?.skipped, 1);
  assert.equal(recorder?.since, "2026-12-04T12:00:00.000Z");
});

test("a search past its time budget answers with what it has and a cursor", async (t) => {
  // No time at all: the search stops at its first pause, whatever the machine.
  const worker = workerOn(
    temporaryFile((remove) => {
      t.onTestFinished(remove);
    }),
    { settings: { searchSeconds: 0 } }
  );
  const many = Array.from(
    { length: 200 },
    (_, index): readonly [Record<string, unknown>, number] => [
      { n: index, spanId: `s${index}` },
      NOON - index * 1000,
    ]
  );
  const result = await runOn(
    worker,
    Effect.gen(function* searching() {
      yield* deliver(many);
      // No index can lead this: every event is read, newest first.
      const where = [{ exists: true, field: "n" }];
      const first = yield* call(search, { limit: 200, where });
      const all = [...first.events];
      let { next } = first;
      while (next !== undefined) {
        const more = yield* call(search, { cursor: next, limit: 200, where });
        all.push(...more.events);
        ({ next } = more);
      }
      return { all, first };
    })
  );
  assert.ok(result._tag === "Success");
  const { all, first } = result.success;
  assert.equal(first.stopped, "time");
  assert.ok(first.events.length > 0 && first.events.length < 200);
  // It says how far back it looked: to its last event, not to the start.
  assert.equal(
    first.searchedBackTo,
    new Date(NOON - (first.events.length - 1) * 1000).toISOString()
  );
  // Following the cursor reaches every event once.
  assert.deepEqual(
    all.map(({ event }) => event.n),
    Array.from({ length: 200 }, (_, index) => index)
  );
});

test("before anything was recorded a search says so, and status still answers", async (t) => {
  const worker = workerWithoutRecorder(
    temporaryFile((remove) => {
      t.onTestFinished(remove);
    })
  );
  const result = await runOn(
    worker,
    Effect.gen(function* early() {
      return {
        fields: yield* Effect.flip(call(fields, {})),
        search: yield* Effect.flip(call(search, {})),
        status: yield* call(status, {}),
      };
    })
  );
  assert.ok(result._tag === "Success");
  assert.ok(result.success.search instanceof StoreUnavailable);
  assert.match(result.success.search.reason, /no events are stored yet/u);
  assert.ok(result.success.fields instanceof StoreUnavailable);
  assert.deepEqual(result.success.status, {
    limits: { megabytes: 2048, retentionDays: 30 },
    stored: { events: 0, megabytes: 0 },
  });
});

test("a session lookup that times out before finding a session can continue", async (t) => {
  const worker = workerOn(
    temporaryFile((remove) => {
      t.onTestFinished(remove);
    }),
    { settings: { searchSeconds: 0 } }
  );
  const result = await runOn(
    worker,
    Effect.gen(function* following() {
      yield* deliver(purchase);
      // These events match the index but have no session name.
      yield* deliver(
        Array.from(
          { length: 32 },
          (_, index): readonly [Record<string, unknown>, number] => [
            { session: { id: "sess-1" }, spanId: `s${index}` },
            NOON - index,
          ]
        )
      );
      const first = yield* call(session, { id: "sess-1" });
      const rest = yield* call(session, {
        id: "sess-1",
        cursor: first.next ?? "",
      });
      return { first, rest };
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.first.stopped, "time");
  assert.equal(result.success.first.hints, undefined);
  assert.equal(result.success.rest.invocations.length, 2);
});
