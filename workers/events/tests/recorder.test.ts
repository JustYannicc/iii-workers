import assert from "node:assert/strict";

import { test, vi } from "vitest";

import { makeIntake } from "../src/intake.ts";
import type { RecorderSettings } from "../src/intake.ts";
import { wideEventOf } from "../src/record.ts";
import {
  DEFAULTS,
  logRecord,
  NOON,
  openStore,
  temporaryFile,
} from "./harness.ts";

const DAY = 86_400_000;

/** Rules that take nothing out of an event. */
const RULES = { neverStored: () => false, now: NOON };

const timeOf = (record: unknown) => {
  const event = wideEventOf(record, RULES);
  return typeof event === "string" ? event : event.time;
};

const intakeOn = (
  store: ReturnType<typeof openStore>,
  overrides: Partial<RecorderSettings> = {}
) => {
  const clock = { now: NOON };
  const current = { ...DEFAULTS, ...overrides };
  const intake = makeIntake(store.writer, {
    now: () => clock.now,
    settings: () => current,
  });
  const flushAll = () => {
    while (intake.flush()) {
      // Until nothing waits.
    }
  };
  return { clock, current, flushAll, intake };
};

test("only a record marked as a wide event with a JSON object for a body is one", () => {
  const event = { action: "shop::buy", order: { id: 7 } };
  const record = logRecord(event, NOON - 5000);
  assert.deepEqual(wideEventOf(record, RULES), {
    event,
    raw: JSON.stringify(event),
    time: NOON - 5000,
  });
  // An engine log line, a record without the mark, one whose mark is not `true`.
  assert.equal(
    wideEventOf(
      { attributes: { file: "mod.rs" }, body: "Worker registered" },
      RULES
    ),
    "not-wide"
  );
  assert.equal(wideEventOf({ body: "{}" }, RULES), "not-wide");
  assert.equal(
    wideEventOf(
      { ...record, attributes: { "evlog.wide_event": "true" } },
      RULES
    ),
    "not-wide"
  );
  assert.equal(wideEventOf(undefined, RULES), "not-wide");
  // Marked, but not an event.
  for (const body of ["not json", "[1,2]", '"text"', "null", 7]) {
    assert.equal(wideEventOf({ ...record, body }, RULES), "unreadable");
  }
});

test("an event's time is the record's, else the event's own, else now; never far ahead", () => {
  const marked = { attributes: { "evlog.wide_event": true } };
  assert.equal(
    timeOf({ ...marked, body: '{"timestamp":"2026-12-04T11:00:00.000Z"}' }),
    NOON - 3_600_000
  );
  assert.equal(timeOf({ ...marked, body: "{}" }), NOON);
  assert.equal(timeOf(logRecord({}, NOON + 60_000)), NOON + 60_000);
  assert.equal(timeOf(logRecord({}, NOON + DAY)), NOON);
});

test("records are stored without their never-stored fields; the rest is counted and left", (t) => {
  const store = openStore(
    temporaryFile((remove) => {
      t.onTestFinished(remove);
    })
  );
  t.onTestFinished(store.close);
  const { flushAll, intake } = intakeOn(store);
  intake.accept(
    logRecord(
      { order: { id: 7 }, user: { name: "Ada", password: "hunter2" } },
      NOON - 1000
    )
  );
  intake.accept({ attributes: { target: "iii" }, body: "Worker registered" });
  intake.accept({ attributes: { "evlog.wide_event": true }, body: "[]" });
  assert.equal(intake.counts().waiting, 1);
  flushAll();
  const { hits } = store.searchAll({ conditions: [], limit: 10 });
  assert.deepEqual(
    hits.map(({ event }) => event),
    [{ order: { id: 7 }, user: { name: "Ada" } }]
  );
  // Not in the event, and not findable either.
  assert.equal(
    store.searchAll({
      conditions: [{ kind: "contains", text: "hunter2" }],
      limit: 10,
    }).hits.length,
    0
  );
  const counts = intake.counts();
  assert.deepEqual(
    [
      counts.received,
      counts.stored,
      counts.skipped,
      counts.dropped,
      counts.waiting,
    ],
    [3, 1, 2, 0, 0]
  );
  assert.equal(counts.lastStored, NOON);
  assert.equal(counts.state, "starting");
  intake.setObserving();
  assert.equal(intake.counts().state, "recording");
});

test("with recording switched off nothing is stored, and the recorder says paused", (t) => {
  const store = openStore(
    temporaryFile((remove) => {
      t.onTestFinished(remove);
    })
  );
  t.onTestFinished(store.close);
  const { flushAll, intake } = intakeOn(store, { record: false });
  intake.accept(logRecord({ a: 1 }, NOON));
  flushAll();
  assert.equal(store.writer.span().events, 0);
  assert.equal(intake.counts().state, "paused");
  assert.equal(intake.counts().received, 1);
});

test("catching up stores what did not arrive live and nothing twice", (t) => {
  const store = openStore(
    temporaryFile((remove) => {
      t.onTestFinished(remove);
    })
  );
  t.onTestFinished(store.close);
  const { flushAll, intake } = intakeOn(store);
  const records = Array.from({ length: 6 }, (_, index) =>
    logRecord({ n: index, spanId: `s${index}` }, NOON - index * 1000)
  );
  for (const record of records.slice(0, 4)) {
    intake.accept(record);
  }
  flushAll();
  intake.catchUp([
    ...records,
    { attributes: { target: "iii" }, body: "Worker registered" },
  ]);
  const counts = intake.counts();
  assert.deepEqual(
    [counts.stored, counts.caughtUp, counts.duplicates, counts.skipped],
    [6, 2, 4, 0]
  );
  assert.equal(store.writer.span().events, 6);
});

test("events older than the retention are removed, the rest kept", (t) => {
  const store = openStore(
    temporaryFile((remove) => {
      t.onTestFinished(remove);
    })
  );
  t.onTestFinished(store.close);
  const { clock, flushAll, intake } = intakeOn(store, { retentionDays: 2 });
  for (let hours = 0; hours < 72; hours += 1) {
    intake.accept(logRecord({ hours }, NOON - hours * 3_600_000));
  }
  flushAll();
  while (intake.prune()) {
    // Until nothing is over.
  }
  // Hours 0 to 47 are inside two days; the event exactly two days old is kept too.
  assert.equal(store.writer.span().events, 49);
  assert.equal(store.writer.span().oldest, NOON - 2 * DAY);
  assert.equal(intake.counts().removed, 23);
  // A day later another day's worth has aged out.
  clock.now = NOON + DAY;
  while (intake.prune()) {
    // Until nothing is over.
  }
  assert.equal(store.writer.span().events, 25);
});

test("at the size limit the oldest events make room; the newest are all there", (t) => {
  const store = openStore(
    temporaryFile((remove) => {
      t.onTestFinished(remove);
    })
  );
  t.onTestFinished(store.close);
  const { flushAll, intake } = intakeOn(store, { maxMegabytes: 16 });
  const filler = "x".repeat(4000);
  // About 30 MB of events into a 16 MB store.
  for (let index = 0; index < 6000; index += 1) {
    intake.accept(
      logRecord({ filler, n: index }, NOON - (6000 - index) * 1000)
    );
    if (index % 500 === 499) {
      flushAll();
      while (intake.prune()) {
        // Until nothing is over.
      }
    }
  }
  assert.ok(store.writer.used() <= 16 * 1024 * 1024);
  const { events } = store.writer.span();
  assert.ok(events > 1000 && events < 6000, String(events));
  assert.equal(intake.counts().removed, 6000 - events);
  const newest = store.searchAll({ conditions: [], limit: events });
  assert.deepEqual(
    newest.hits.map(({ event }) => event.n),
    Array.from({ length: events }, (_, index) => 5999 - index)
  );
});

test("more waiting than the recorder holds is dropped and counted, never thrown", (t) => {
  const store = openStore(
    temporaryFile((remove) => {
      t.onTestFinished(remove);
    })
  );
  t.onTestFinished(store.close);
  const { flushAll, intake } = intakeOn(store);
  for (let index = 0; index < 20_010; index += 1) {
    intake.accept(logRecord({ n: index }, NOON - index));
  }
  assert.equal(intake.counts().waiting, 20_000);
  assert.equal(intake.counts().dropped, 10);
  flushAll();
  assert.equal(store.writer.span().events, 20_000);
});

test("a store that refuses a write loses that batch, says so, and takes the next", (t) => {
  const store = openStore(
    temporaryFile((remove) => {
      t.onTestFinished(remove);
    })
  );
  const { flushAll, intake } = intakeOn(store);
  // Watched, not replaced: what the store says still reaches stderr.
  const said = vi.spyOn(console, "error");
  t.onTestFinished(() => {
    said.mockRestore();
  });
  store.close();
  intake.accept(logRecord({ a: 1 }, NOON));
  assert.doesNotThrow(flushAll);
  assert.equal(intake.counts().dropped, 1);
  assert.equal(intake.prune(), false);
  assert.match(String(said.mock.calls[0]?.[0]), /1 events not stored/u);
});
