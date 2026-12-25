import assert from "node:assert/strict";

import type { Duration } from "effect";
import {
  Cron,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Predicate,
  Result,
} from "effect";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";
import { call } from "iii-effect";
import type { IIIWorker, ObserveOptions } from "iii-effect";
import { test } from "vitest";

import {
  cronForInterval,
  declaredCron,
  isFire,
  schedule,
  toIIIExpression,
} from "../src/schedule.ts";
import type { Run } from "../src/schedule.ts";
// Cron jobs without an engine: the conversion to iii's expression, and the guards a tick passes
// through, fired by calling the job's function with a tick as the cron worker would.
import { fromCron } from "./support/schedule.ts";
import { testWorker } from "./support/test-worker.ts";

const YEAR_START = new Date("2026-01-01T00:00:00Z");
const YEAR_END = new Date("2027-01-01T00:00:00Z");

const tick = (at: string, expression = "") => ({
  input: { actual_time: at, expression, scheduled_time: at },
});

// Every fire of a Cron within 2026.
const within = (cron: Cron.Cron) => {
  const times: number[] = [];
  for (const at of Cron.sequence(cron, YEAR_START)) {
    if (at >= YEAR_END) {
      break;
    }
    times.push(at.getTime());
  }
  return times;
};

const skippedOf = (event: WideEvent | undefined) =>
  Predicate.hasProperty(event?.cron, "skipped")
    ? event.cron.skipped
    : undefined;

const expressed = (input: Duration.Input) =>
  Result.getOrThrow(cronForInterval(input));

const refused = (input: Duration.Input) => {
  const result = cronForInterval(input);
  return Result.isFailure(result) ? result.failure.reason : undefined;
};

const withJob = async <A, E>(
  job: Layer.Layer<never, unknown, IIIWorker>,
  effect: Effect.Effect<A, E, IIIWorker>
) => {
  const events: WideEvent[] = [];
  const observers: {
    source: unknown;
    target: string;
    options: ObserveOptions;
  }[] = [];
  const live = job.pipe(
    Layer.provideMerge(
      testWorker({
        onEvent: (event) => {
          events.push(event);
        },
        onObserve: (observer) => {
          observers.push(observer);
        },
      })
    ),
    Layer.provideMerge(TestClock.layer())
  );
  const result = await Effect.runPromise(effect.pipe(Effect.provide(live)));
  return { events, observers, result };
};

test("a Cron converts to iii's expression, exactly when it can", () => {
  const cases: [string, string | undefined, string, boolean][] = [
    [
      "*/5 * * * * *",
      undefined,
      "0,5,10,15,20,25,30,35,40,45,50,55 * * * * *",
      true,
    ],
    ["0 9 * * MON-FRI", undefined, "0 0 9 * * Mon,Tue,Wed,Thu,Fri", true],
    ["30 2 1 * *", "UTC", "0 30 2 1 * *", true],
    ["0 9 * * SUN", undefined, "0 0 9 * * Sun", true],
    ["0 9 * * *", "America/Chicago", "0 0 14,15 * * *", false],
    ["0 9 * * *", "Asia/Kolkata", "0 30 3 * * *", false],
    ["0 9 * * *", "+02:00", "0 0 7 * * *", false],
    ["0 0 13 * FRI", undefined, "0 0 0 * * *", false],
  ];
  for (const [expression, zone, expected, exact] of cases) {
    const cron = Cron.parseUnsafe(expression, zone ?? "UTC");
    const conversion = toIIIExpression(cron, YEAR_START);
    assert.equal(conversion.expression, expected, expression);
    assert.equal(conversion.exact, exact, expression);
  }
});

test("over a year the guarded UTC superset fires exactly when Effect does, across DST", () => {
  const cases: [string, string][] = [
    ["0 9 * * *", "America/Chicago"],
    ["0 9 * * *", "Asia/Kolkata"],
    // 02:30 does not exist on the spring-forward day; Effect moves it to 03:30.
    ["30 2 * * *", "America/Chicago"],
    // 01:30 happens twice on the fall-back day; Effect runs the earlier one.
    ["30 1 * * *", "America/New_York"],
    // Restricted day-of-month OR weekday.
    ["0 0 13 * FRI", "UTC"],
  ];
  for (const [expression, zone] of cases) {
    const cron = Cron.parseUnsafe(expression, zone);
    const superset = Cron.parseUnsafe(
      toIIIExpression(cron, YEAR_START).expression,
      "UTC"
    );
    const fires = within(cron);
    const ticks = within(superset);
    const guarded = ticks.filter((at) => isFire(cron, superset, new Date(at)));
    assert.ok(
      ticks.length >= fires.length,
      `${expression} ${zone}: a superset`
    );
    assert.deepEqual(guarded, fires, `${expression} ${zone}`);
  }
});

test("a job's contract carries its mark, and none when it names none", () => {
  const options = { cron: "0 9 * * *", description: "Test job." };
  const marked = schedule(
    { ...options, id: "test::marked", onBehalf: "nobody_else" },
    () => Effect.void
  );
  const plain = schedule({ ...options, id: "test::plain" }, () => Effect.void);
  assert.equal(marked.spec.onBehalf, "nobody_else");
  assert.equal(plain.spec.onBehalf, undefined);
});

test("the job observes cron::on-tick with the converted expression", async () => {
  const job = schedule(
    { cron: "0 9 * * MON-FRI", description: "Test job.", id: "test::job" },
    () => Effect.void
  );
  const { observers } = await withJob(job.layer, Effect.void);
  assert.deepEqual(observers, [
    {
      options: { id: "test::job@cron::on-tick" },
      source: {
        args: { expression: "0 0 9 * * Mon,Tue,Wed,Thu,Fri" },
        function_id: "cron::on-tick",
      },
      target: "test::job",
    },
  ]);
});

test("a call with {} is refused unless the job allows a run by hand, and a tick not delivered always is", async () => {
  const runs: Run[] = [];
  const job = schedule(
    { cron: "*/2 * * * * *", description: "Test job.", id: "test::job" },
    (run) =>
      Effect.sync(() => {
        runs.push(run);
      })
  );
  const at = "2026-12-04T16:43:38+00:00";
  const { events, result } = await withJob(
    job.layer,
    Effect.all([
      call(job.spec, {}),
      // A tick of the caller's own making, and one for another observer: neither is delivered.
      call(job.spec, tick(at, job.conversion.expression)),
      call(job.spec, tick(at, job.conversion.expression), {
        metadata: { __test_observer: "someone-elses-observer" },
      }),
    ])
  );
  assert.deepEqual(
    result.map((each) => each.skipped),
    ["not delivered", "not delivered", "not delivered"]
  );
  assert.equal(runs.length, 0);
  assert.equal(events.length, 3);
  assert.deepEqual(events[0]?.cron, {
    expression: job.conversion.expression,
    manual: true,
    scheduled: result[0]?.scheduled,
    skipped: "not delivered",
  });
});

test("a job that allows a run by hand runs on a call with {} and says so on the wide event", async () => {
  const runs: Run[] = [];
  const job = schedule(
    {
      cron: "*/2 * * * * *",
      description: "Test job.",
      id: "test::job",
      manual: "allow",
    },
    (run) =>
      Effect.sync(() => {
        runs.push(run);
      })
  );
  const { events, result } = await withJob(job.layer, call(job.spec, {}));
  assert.equal(result.ran, true);
  assert.equal(runs.length, 1);
  assert.equal(runs[0]?.manual, true);
  assert.equal(runs[0]?.actual, undefined);
  assert.equal(events.length, 1);
  assert.deepEqual(events[0]?.cron, {
    expression: job.conversion.expression,
    manual: true,
    scheduled: result.scheduled,
  });
});

test("a tick runs the job with its times on the wide event", async () => {
  const job = schedule(
    { cron: "*/2 * * * * *", description: "Test job.", id: "test::job" },
    () => Effect.void
  );
  const at = "2026-12-04T16:43:38+00:00";
  const { events, result } = await withJob(
    job.layer,
    call(job.spec, tick(at, job.conversion.expression), fromCron(job))
  );
  assert.deepEqual(result, {
    ran: true,
    scheduled: "2026-12-04T16:43:38.000Z",
  });
  assert.deepEqual(events[0]?.cron, {
    actual: at,
    expression: job.conversion.expression,
    manual: false,
    scheduled: "2026-12-04T16:43:38.000Z",
  });
});

test("a tick while the last run still runs is skipped", async () => {
  const started = Deferred.makeUnsafe<boolean>();
  const release = Deferred.makeUnsafe<boolean>();
  let runs = 0;
  const job = schedule(
    { cron: "*/2 * * * * *", description: "Test job.", id: "test::job" },
    () =>
      Effect.gen(function* slowRun() {
        runs += 1;
        yield* Deferred.succeed(started, true);
        yield* Deferred.await(release);
      })
  );
  const { events, result } = await withJob(
    job.layer,
    Effect.gen(function* overlap() {
      const first = yield* Effect.forkChild(
        call(job.spec, tick("2026-12-04T16:43:38+00:00"), fromCron(job))
      );
      yield* Deferred.await(started);
      const second = yield* call(
        job.spec,
        tick("2026-12-04T16:43:40+00:00"),
        fromCron(job)
      );
      yield* Deferred.succeed(release, true);
      return { first: yield* Fiber.join(first), second };
    })
  );
  assert.equal(runs, 1);
  assert.equal(result.first.ran, true);
  assert.deepEqual(result.second, {
    ran: false,
    scheduled: "2026-12-04T16:43:40.000Z",
    skipped: "previous run still running",
  });
  assert.ok(
    events.some((event) => skippedOf(event) === "previous run still running")
  );
});

test("with overlap allow, a tick while the last run still runs runs too", async () => {
  const both = Deferred.makeUnsafe<boolean>();
  let runs = 0;
  const job = schedule(
    {
      cron: "*/2 * * * * *",
      description: "Test job.",
      id: "test::job",
      overlap: "allow",
    },
    () =>
      Effect.gen(function* untilBothRun() {
        runs += 1;
        if (runs === 2) {
          yield* Deferred.succeed(both, true);
        }
        yield* Deferred.await(both);
      })
  );
  const { result } = await withJob(
    job.layer,
    Effect.all(
      [
        call(job.spec, tick("2026-12-04T16:43:38+00:00"), fromCron(job)),
        call(job.spec, tick("2026-12-04T16:43:40+00:00"), fromCron(job)),
      ],
      { concurrency: 2 }
    )
  );
  assert.deepEqual(
    result.map((outcome) => outcome.ran),
    [true, true]
  );
});

test("a second tick for the same scheduled time is ignored", async () => {
  let runs = 0;
  const job = schedule(
    { cron: "*/2 * * * * *", description: "Test job.", id: "test::job" },
    () =>
      Effect.sync(() => {
        runs += 1;
      })
  );
  const at = "2026-12-04T16:43:38+00:00";
  const { events, result } = await withJob(
    job.layer,
    Effect.all([
      call(job.spec, tick(at), fromCron(job)),
      call(job.spec, tick(at), fromCron(job)),
    ])
  );
  assert.equal(runs, 1);
  assert.equal(result[0].ran, true);
  assert.equal(result[1].skipped, "duplicate tick");
  assert.equal(skippedOf(events[1]), "duplicate tick");
});

test("a zoned job skips the superset's ticks that are not its own", async () => {
  let runs = 0;
  const job = schedule(
    {
      cron: Cron.parseUnsafe("0 9 * * *", "America/Chicago"),
      description: "Test job.",
      id: "test::job",
    },
    () =>
      Effect.sync(() => {
        runs += 1;
      })
  );
  // 09:00 in Chicago in winter is 15:00 UTC; the superset also ticks at 14:00 UTC.
  const { result } = await withJob(
    job.layer,
    Effect.all([
      call(job.spec, tick("2026-01-15T14:00:00+00:00"), fromCron(job)),
      call(job.spec, tick("2026-01-15T15:00:00+00:00"), fromCron(job)),
    ])
  );
  assert.equal(result[0].skipped, "not a fire of the Cron");
  assert.equal(result[1].ran, true);
  assert.equal(runs, 1);
});

test("cronForInterval repeats intervals that divide a minute, an hour or a day", () => {
  assert.equal(expressed("5 seconds"), "*/5 * * * * *");
  assert.equal(expressed("5 minutes"), "0 */5 * * * *");
  assert.equal(expressed("6 hours"), "0 0 */6 * * *");
  assert.equal(expressed("1 day"), "0 0 0 * * *");
  assert.equal(
    refused("90 seconds"),
    "more than a minute, and not whole minutes"
  );
  assert.equal(refused("7 hours"), "7 h does not divide a day");
  assert.equal(refused("45 seconds"), "45 s does not divide a minute");
  assert.equal(
    refused("500 millis"),
    "cron counts whole seconds, at least one"
  );
  assert.match(refused("2 days") ?? "", /^longer than a day/u);
});

test("a job's description names its own Cron, which declaredCron reads back", () => {
  const cron = Cron.parseUnsafe("30 6 * * MON-FRI", "America/Chicago");
  const { spec } = schedule(
    { cron, description: "Starts it (every morning).", id: "job::morning" },
    () => Effect.void
  );
  const declared = declaredCron(spec.description);
  assert.equal(declared?.said, "Starts it (every morning).");
  assert.ok(Cron.equals(declared.cron, cron));
  assert.equal(declaredCron("Starts it (every morning)."), undefined);
});

/** The contract of a job that says whether a call may run it by hand. */
const handRunJob = (manual: "allow" | "refuse") =>
  schedule(
    {
      cron: "*/5 * * * *",
      description: "Sweeps.",
      id: "shop::sweep",
      manual,
    },
    () => Effect.void
  ).spec;

test("a job only its own observer runs is bound to its caller; one a person may run by hand is not", () => {
  assert.equal(handRunJob("refuse").callerBound, true);
  assert.equal(handRunJob("allow").callerBound, undefined);
});
