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
import { CallFailed, call, memoryState } from "iii-effect";
import type {
  IIIWorker,
  MemoryState,
  ObserveOptions,
  TestLayerOptions,
} from "iii-effect";
import { stateGet, stateSet, stateSwap } from "iii-effect/state";
import { test } from "vitest";

import {
  cronForInterval,
  declaredCron,
  isFire,
  schedule,
  toIIIExpression,
} from "../src/schedule.ts";
import type { Run } from "../src/schedule.ts";
import { landLate, loseAnswer } from "./support/lost-answer.ts";
// Cron jobs without an engine: the conversion to iii's expression, and the guards a tick passes
// through, fired by calling the job's function with a tick as the cron worker would.
import { fromCron } from "./support/schedule.ts";
import { testWorker } from "./support/test-worker.ts";
import { until } from "./support/wait.ts";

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

const isCheck = (event: WideEvent | undefined) =>
  Predicate.hasProperty(event?.cron, "catch_up");

const expressed = (input: Duration.Input) =>
  Result.getOrThrow(cronForInterval(input));

const refused = (input: Duration.Input) => {
  const result = cronForInterval(input);
  return Result.isFailure(result) ? result.failure.reason : undefined;
};

type Intercept = NonNullable<TestLayerOptions["intercept"]>;

// The checks for missed fires one process sent (calls with `catchUp`) and has seen answered. Reset
// by each process; tests run one after another.
const checkCalls = { answered: 0, sent: 0 };

const isCheckCall = (payload: unknown) =>
  Predicate.hasProperty(payload, "catchUp") && payload.catchUp === true;

// Counts checks around `intercept`, the test's own.
const countingChecks =
  (intercept?: Intercept): Intercept =>
  (made, proceed) => {
    const own = intercept === undefined ? proceed : intercept(made, proceed);
    if (!isCheckCall(made.payload)) {
      return own;
    }
    checkCalls.sent += 1;
    return Effect.ensuring(
      own,
      Effect.sync(() => {
        checkCalls.answered += 1;
      })
    );
  };

const checksAnswered = () => checkCalls.answered === checkCalls.sent;

// The check a job with `missed` sends when it starts has been answered, so it holds the run gate
// no longer.
const startChecked = until(
  "the check at start to be answered",
  () => checkCalls.answered >= 1 && checksAnswered(),
  () => checkCalls
);

const runJob = async <A, E>(
  job: Layer.Layer<never, unknown, IIIWorker>,
  effect: Effect.Effect<A, E, IIIWorker>,
  checksAtStart: boolean,
  state: MemoryState = memoryState(),
  intercept?: Intercept
) => {
  checkCalls.answered = 0;
  checkCalls.sent = 0;
  const events: WideEvent[] = [];
  const observers: {
    source: unknown;
    target: string;
    options: ObserveOptions;
  }[] = [];
  const live = job.pipe(
    Layer.provideMerge(
      testWorker({
        intercept: countingChecks(intercept),
        onEvent: (event) => {
          // A job with `missed` checks for missed fires when it starts; these tests are about ticks.
          if (!isCheck(event)) {
            events.push(event);
          }
        },
        onObserve: (observer) => {
          observers.push(observer);
        },
        state,
      })
    )
  );
  // The clock stands at 1970, so a check at start finds nothing missed and writes nothing.
  const result = await Effect.runPromise(
    (checksAtStart ? Effect.andThen(startChecked, effect) : effect).pipe(
      Effect.provide(live.pipe(Layer.provideMerge(TestClock.layer())))
    )
  );
  return { events, observers, result };
};

// A job without `missed`: nothing runs in the background.
const withJob = async <A, E>(
  job: Layer.Layer<never, unknown, IIIWorker>,
  effect: Effect.Effect<A, E, IIIWorker>,
  state?: MemoryState,
  intercept?: Intercept
) => await runJob(job, effect, false, state, intercept);

// A job with `missed`, whose ticks are sent once its check at start was answered.
const withMissedJob = async <A, E>(
  job: Layer.Layer<never, unknown, IIIWorker>,
  effect: Effect.Effect<A, E, IIIWorker>,
  state?: MemoryState,
  intercept?: Intercept
) => await runJob(job, effect, true, state, intercept);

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

test("with a claim, one of two copies runs each tick", async () => {
  let runs = 0;
  const copy = (id: string) =>
    schedule(
      {
        claim: { key: "shared", scope: "test-claims" },
        cron: "*/2 * * * * *",
        description: "Test job.",
        id,
      },
      () =>
        Effect.sync(() => {
          runs += 1;
        })
    );
  const [a, b] = [copy("test-a::job"), copy("test-b::job")];
  const at = "2026-12-04T16:43:38+00:00";
  const { result } = await withJob(
    Layer.mergeAll(a.layer, b.layer),
    Effect.all([
      call(a.spec, tick(at), fromCron(a)),
      call(b.spec, tick(at), fromCron(b)),
    ])
  );
  assert.equal(runs, 1);
  assert.deepEqual(
    result.map((outcome) => outcome.skipped),
    [undefined, "claimed by another copy"]
  );
});

test("with a claim, a fire whose claim answer was lost runs once", async () => {
  let runs = 0;
  const copy = (id: string) =>
    schedule(
      {
        claim: { key: "shared", scope: "test-claims" },
        cron: "*/2 * * * * *",
        description: "Test job.",
        id,
      },
      () =>
        Effect.sync(() => {
          runs += 1;
        })
    );
  const [a, b] = [copy("test-a::job"), copy("test-b::job")];
  const at = "2026-12-04T16:43:38+00:00";
  const { intercept, seen } = loseAnswer(stateSwap.id);
  const { result } = await withJob(
    Layer.mergeAll(a.layer, b.layer),
    Effect.all([
      Effect.result(call(a.spec, tick(at), fromCron(a))),
      Effect.result(call(b.spec, tick(at), fromCron(b))),
    ]),
    memoryState(),
    intercept
  );
  assert.equal(seen.lost, 1);
  assert.equal(runs, 1);
  assert.deepEqual(
    result.map((outcome) =>
      Result.isSuccess(outcome) ? outcome.success.skipped : "failed"
    ),
    [undefined, "claimed by another copy"]
  );
});

test("with a claim, a fire whose claim lands only after it was read back runs once", async () => {
  let runs = 0;
  const job = schedule(
    {
      claim: { key: "shared", scope: "test-claims" },
      cron: "*/2 * * * * *",
      description: "Test job.",
      id: "test-a::job",
    },
    () =>
      Effect.sync(() => {
        runs += 1;
      })
  );
  const { intercept, seen } = landLate(stateSwap.id, stateGet.id);
  const { result } = await withJob(
    job.layer,
    call(job.spec, tick("2026-12-04T16:43:38+00:00"), fromCron(job)),
    memoryState(),
    intercept
  );
  assert.equal(seen.lost, 1);
  assert.equal(result.skipped, undefined);
  assert.equal(runs, 1);
});

// The first compare-and-set times out without reaching the store.
const neverLands = () => {
  let failed = false;
  const intercept: Intercept = (made, proceed) => {
    if (made.functionId !== stateSwap.id || failed) {
      return proceed;
    }
    failed = true;
    return Effect.fail(
      new CallFailed({
        code: "TIMEOUT",
        functionId: made.functionId,
        message: "no answer",
      })
    );
  };
  return intercept;
};

test("with a claim, a claim that timed out without landing is tried again, and one copy runs", async () => {
  let runs = 0;
  const copy = (id: string) =>
    schedule(
      {
        claim: { key: "shared", scope: "test-claims" },
        cron: "*/2 * * * * *",
        description: "Test job.",
        id,
      },
      () =>
        Effect.sync(() => {
          runs += 1;
        })
    );
  const [a, b] = [copy("test-a::job"), copy("test-b::job")];
  const at = "2026-12-04T16:43:38+00:00";
  const { result } = await withJob(
    Layer.mergeAll(a.layer, b.layer),
    Effect.all([
      call(a.spec, tick(at), fromCron(a)),
      call(b.spec, tick(at), fromCron(b)),
    ]),
    memoryState(),
    neverLands()
  );
  assert.equal(runs, 1);
  assert.deepEqual(
    result.map((outcome) => outcome.skipped),
    [undefined, "claimed by another copy"]
  );
});

test("with a claim, a fire an earlier version claimed as a bare time is not run again", async () => {
  let runs = 0;
  const job = schedule(
    {
      claim: { key: "shared", scope: "test-claims" },
      cron: "*/2 * * * * *",
      description: "Test job.",
      id: "test-a::job",
    },
    () =>
      Effect.sync(() => {
        runs += 1;
      })
  );
  const at = "2026-12-04T16:43:38.000Z";
  const state = memoryState();
  state(stateSet.id, { key: "shared", scope: "test-claims", value: at });
  const { result } = await withJob(
    job.layer,
    call(job.spec, tick(at), fromCron(job)),
    state
  );
  assert.equal(result.skipped, "claimed by another copy");
  assert.equal(runs, 0);
});

test("overlap queue leaves holding to the engine: max_in_flight 1, no local skip", async () => {
  let runs = 0;
  const job = schedule(
    {
      cron: "*/2 * * * * *",
      description: "Test job.",
      id: "test::job",
      overlap: "queue",
    },
    () =>
      Effect.sync(() => {
        runs += 1;
      })
  );
  const { observers, result } = await withJob(
    job.layer,
    Effect.all(
      [
        call(job.spec, tick("2026-12-04T16:43:38+00:00"), fromCron(job)),
        call(job.spec, tick("2026-12-04T16:43:40+00:00"), fromCron(job)),
      ],
      { concurrency: 2 }
    )
  );
  assert.deepEqual(observers[0]?.options, {
    id: "test::job@cron::on-tick",
    max_in_flight: 1,
  });
  assert.equal(runs, 2);
  assert.ok(result.every((outcome) => outcome.ran));
});

const missedJob = (runs: Run[], cron: Cron.Cron | string = "*/2 * * * * *") =>
  schedule(
    {
      cron,
      description: "Test job.",
      id: "test::job",
      missed: { run: "once", scope: "test-missed" },
    },
    (run) =>
      Effect.sync(() => {
        runs.push(run);
      })
  );

const missedOf = (event: WideEvent | undefined) =>
  Predicate.hasProperty(event?.cron, "missed") ? event.cron.missed : undefined;

test("after a restart the first fire runs once for the fires it missed", async () => {
  const state = memoryState();
  const runs: Run[] = [];
  const job = missedJob(runs);
  // The first process handles 16:43:38, then stops; nothing to catch up on a first fire.
  const before = await withMissedJob(
    job.layer,
    call(job.spec, tick("2026-12-04T16:43:38+00:00"), fromCron(job)),
    state
  );
  assert.equal(missedOf(before.events[0]), undefined);
  // The next process sees 16:43:46 first: 40, 42 and 44 went unobserved.
  const after = await withMissedJob(
    job.layer,
    Effect.all([
      call(job.spec, tick("2026-12-04T16:43:46+00:00"), fromCron(job)),
      call(job.spec, tick("2026-12-04T16:43:48+00:00"), fromCron(job)),
    ]),
    state
  );
  assert.deepEqual(
    runs.map((run) => [run.scheduled.toISOString(), run.missed]),
    [
      ["2026-12-04T16:43:38.000Z", false],
      ["2026-12-04T16:43:44.000Z", true],
      ["2026-12-04T16:43:46.000Z", false],
      ["2026-12-04T16:43:48.000Z", false],
    ]
  );
  assert.deepEqual(missedOf(after.events[0]), {
    count: 3,
    first: "2026-12-04T16:43:40.000Z",
  });
  assert.equal(missedOf(after.events[1]), undefined);
});

test("after a gap of more fires than are counted, the catch-up is for the latest", async () => {
  const state = memoryState();
  const runs: Run[] = [];
  const job = missedJob(runs, "* * * * * *");
  await withMissedJob(
    job.layer,
    call(job.spec, tick("2026-12-04T00:00:00+00:00"), fromCron(job)),
    state
  );
  // 20,000 fires went unobserved, the latest at 05:33:20.
  const { events } = await withMissedJob(
    job.layer,
    call(job.spec, tick("2026-12-04T05:33:21+00:00"), fromCron(job)),
    state
  );
  assert.deepEqual(
    runs.map((run) => [run.scheduled.toISOString(), run.missed]),
    [
      ["2026-12-04T00:00:00.000Z", false],
      ["2026-12-04T05:33:20.000Z", true],
      ["2026-12-04T05:33:21.000Z", false],
    ]
  );
  assert.deepEqual(missedOf(events[0]), {
    count: 10_000,
    first: "2026-12-04T00:00:01.000Z",
  });
});

test("a tick whose record answer was lost still catches up the fires before it, once", async () => {
  const state = memoryState();
  const runs: Run[] = [];
  const job = missedJob(runs);
  await withMissedJob(
    job.layer,
    call(job.spec, tick("2026-12-04T16:43:38+00:00"), fromCron(job)),
    state
  );
  // The next process's first compare-and-set is the tick's: its check at start finds nothing.
  const { intercept, seen } = loseAnswer(stateSwap.id);
  await withMissedJob(
    job.layer,
    Effect.all([
      call(job.spec, tick("2026-12-04T16:43:46+00:00"), fromCron(job)),
      call(job.spec, tick("2026-12-04T16:43:48+00:00"), fromCron(job)),
    ]),
    state,
    intercept
  );
  assert.equal(seen.lost, 1);
  assert.deepEqual(
    runs.map((run) => [run.scheduled.toISOString(), run.missed]),
    [
      ["2026-12-04T16:43:38.000Z", false],
      ["2026-12-04T16:43:44.000Z", true],
      ["2026-12-04T16:43:46.000Z", false],
      ["2026-12-04T16:43:48.000Z", false],
    ]
  );
});

test("a tick whose record write timed out without landing writes it again and catches up once", async () => {
  const state = memoryState();
  const runs: Run[] = [];
  const job = missedJob(runs);
  await withMissedJob(
    job.layer,
    call(job.spec, tick("2026-12-04T16:43:38+00:00"), fromCron(job)),
    state
  );
  await withMissedJob(
    job.layer,
    call(job.spec, tick("2026-12-04T16:43:46+00:00"), fromCron(job)),
    state,
    neverLands()
  );
  assert.equal(
    state(stateGet.id, { key: "test::job", scope: "test-missed" })?.value,
    "2026-12-04T16:43:46.000Z"
  );
  assert.deepEqual(
    runs.map((run) => [run.scheduled.toISOString(), run.missed]),
    [
      ["2026-12-04T16:43:38.000Z", false],
      ["2026-12-04T16:43:44.000Z", true],
      ["2026-12-04T16:43:46.000Z", false],
    ]
  );
});

const withMissed = (every: Duration.Input, grace: Duration.Input) => () =>
  schedule(
    {
      cron: "*/2 * * * * *",
      description: "Test job.",
      id: "test::job",
      missed: { every, grace, run: "once", scope: "test-jobs" },
    },
    () => Effect.void
  );

test("a missed check interval that is not positive, or a negative grace, is refused", () => {
  assert.throws(withMissed("0 millis", "5 seconds"), /every/u);
  assert.throws(withMissed("-1 minute", "5 seconds"), /every/u);
  assert.throws(withMissed("1 minute", "-5 seconds"), /grace/u);
  assert.doesNotThrow(withMissed("1 minute", "0 millis"));
});

test("claim and missed in one state slot are refused", () => {
  assert.throws(
    () =>
      schedule(
        {
          claim: { scope: "test-jobs" },
          cron: "*/2 * * * * *",
          description: "Test job.",
          id: "test::job",
          missed: { run: "once", scope: "test-jobs" },
        },
        () => Effect.void
      ),
    /claim and missed/u
  );
});

test("missed fires of a zoned Cron are Effect's own fires", async () => {
  const runs: Run[] = [];
  const job = missedJob(runs, Cron.parseUnsafe("0 9 * * *", "America/Chicago"));
  const { events } = await withMissedJob(
    job.layer,
    Effect.all([
      call(job.spec, tick("2026-01-14T15:00:00+00:00"), fromCron(job)),
      call(job.spec, tick("2026-01-16T15:00:00+00:00"), fromCron(job)),
    ])
  );
  assert.deepEqual(missedOf(events[1]), {
    count: 1,
    first: "2026-01-15T15:00:00.000Z",
  });
});

test("without the state worker a fire runs and catches nothing up", async () => {
  const real = memoryState();
  const runs: Run[] = [];
  const job = missedJob(runs);
  await withMissedJob(
    job.layer,
    call(job.spec, tick("2026-12-04T16:43:38+00:00"), fromCron(job)),
    real
  );
  const { events } = await withMissedJob(
    job.layer,
    call(job.spec, tick("2026-12-04T16:43:46+00:00"), fromCron(job)),
    (id, payload) => (id === "state::get" ? undefined : real(id, payload))
  );
  assert.equal(runs.length, 2);
  assert.ok(runs.every((run) => !run.missed));
  assert.ok(Predicate.hasProperty(events[0]?.cron, "missed_error"));
});

test("a failing catch-up still lets the fire run, then fails the invocation", async () => {
  const state = memoryState();
  const runs: Run[] = [];
  const job = schedule(
    {
      cron: "*/2 * * * * *",
      description: "Test job.",
      id: "test::job",
      missed: { run: "once", scope: "test-missed" },
    },
    (run) =>
      run.missed
        ? Effect.die("catch-up broke")
        : Effect.sync(() => {
            runs.push(run);
          })
  );
  await withMissedJob(
    job.layer,
    call(job.spec, tick("2026-12-04T16:43:38+00:00"), fromCron(job)),
    state
  );
  const { result } = await withMissedJob(
    job.layer,
    Effect.result(
      call(job.spec, tick("2026-12-04T16:43:46+00:00"), fromCron(job))
    ),
    state
  );
  assert.equal(result._tag, "Failure");
  assert.equal(
    runs.at(-1)?.scheduled.toISOString(),
    "2026-12-04T16:43:46.000Z"
  );
});

// A daily job at 04:00 UTC with `missed`, its runs as `<scheduled> <missed?>`.
const dailyJob = (
  runs: string[],
  overlap: "skip" | "allow" = "skip",
  hold?: Deferred.Deferred<boolean>
) =>
  schedule(
    {
      cron: "0 4 * * *",
      description: "Test job.",
      id: "test::daily",
      missed: { run: "once", scope: "test-missed" },
      overlap,
    },
    (run) =>
      Effect.gen(function* daily() {
        runs.push(
          `${run.scheduled.toISOString()}${run.missed ? " missed" : ""}`
        );
        if (run.missed && hold !== undefined) {
          yield* Deferred.await(hold);
        }
      })
  );

const DAY_1 = "2026-12-01T04:00:00Z";
const DAY_2 = "2026-12-02T04:00:00Z";
const DAY_3 = "2026-12-03T04:00:00Z";
const DAY_4 = "2026-12-04T04:00:00Z";
const record = { key: "test::daily", scope: "test-missed" };

const setTime = (iso: string) => TestClock.setTime(Date.parse(iso));

// The job's checks are answered and its loop waits on the clock for the next one: whatever the
// clock's last move woke has run.
const settled = until(
  "the checks to be answered and the next one to wait on the clock",
  TestClock.testClockWith((clock) =>
    Effect.sync(() => checksAnswered() && clock.stateUnsafe().sleeps.length > 0)
  ),
  () => checkCalls
);

// One worker process: the job's layer on a test worker over `state`, for as long as `body` runs,
// which starts once `ready` holds (by default: the check at start was answered).
const process = <A, E>(
  job: ReturnType<typeof dailyJob>,
  state: MemoryState,
  events: WideEvent[],
  body: Effect.Effect<A, E, IIIWorker>,
  intercept?: Intercept,
  ready: Effect.Effect<void> = Effect.andThen(startChecked, settled)
) =>
  Effect.scoped(
    Effect.gen(function* processLife() {
      checkCalls.answered = 0;
      checkCalls.sent = 0;
      yield* Layer.build(job.layer);
      yield* ready;
      return yield* body;
    })
  ).pipe(
    Effect.provide(
      testWorker({
        intercept: countingChecks(intercept),
        onEvent: (event) => {
          events.push(event);
        },
        state,
      })
    )
  );

const onTestClock = async <A, E>(effect: Effect.Effect<A, E>) =>
  await Effect.runPromise(effect.pipe(Effect.provide(TestClock.layer())));

test("a worker back after a missed daily fire catches it up when it starts, once", async () => {
  const state = memoryState();
  const runs: string[] = [];
  const events: WideEvent[] = [];
  const job = dailyJob(runs);
  await onTestClock(
    Effect.gen(function* restart() {
      yield* setTime(DAY_1);
      yield* process(
        job,
        state,
        [],
        call(job.spec, tick(DAY_1), fromCron(job))
      );
      // Down from before 04:00 on day 2 until 30 s after it.
      yield* setTime("2026-12-02T04:00:30Z");
      yield* process(
        job,
        state,
        events,
        Effect.gen(function* backUp() {
          const again = yield* call(job.spec, { catchUp: true });
          assert.equal(again.skipped, "nothing missed");
          yield* setTime(DAY_3);
          // The check the day woke is answered first, so what follows sees only the tick.
          yield* settled;
          yield* call(job.spec, tick(DAY_3), fromCron(job));
        })
      );
    })
  );
  assert.deepEqual(runs, [
    "2026-12-01T04:00:00.000Z",
    "2026-12-02T04:00:00.000Z missed",
    "2026-12-03T04:00:00.000Z",
  ]);
  const caughtUp = events.find((event) => missedOf(event) !== undefined);
  assert.ok(isCheck(caughtUp));
  assert.deepEqual(missedOf(caughtUp), {
    count: 1,
    first: "2026-12-02T04:00:00.000Z",
  });
});

test("a check whose answer was lost still runs the missed fire, once", async () => {
  const state = memoryState();
  const runs: string[] = [];
  const job = dailyJob(runs);
  const { intercept, seen } = loseAnswer(stateSwap.id);
  await onTestClock(
    Effect.gen(function* lostCheck() {
      yield* setTime(DAY_1);
      yield* process(
        job,
        state,
        [],
        call(job.spec, tick(DAY_1), fromCron(job))
      );
      yield* setTime("2026-12-02T04:00:30Z");
      // The check at start claims day 2's fire and loses the answer; a second check finds nothing.
      yield* process(
        job,
        state,
        [],
        Effect.gen(function* backUp() {
          const again = yield* call(job.spec, { catchUp: true });
          assert.equal(again.skipped, "nothing missed");
        }),
        intercept
      );
    })
  );
  assert.equal(seen.lost, 1);
  assert.deepEqual(runs, [
    "2026-12-01T04:00:00.000Z",
    "2026-12-02T04:00:00.000Z missed",
  ]);
});

test("a worker that stayed up catches a missed fire up at its next check", async () => {
  const state = memoryState();
  const runs: string[] = [];
  const job = dailyJob(runs);
  const checks: WideEvent[] = [];
  await onTestClock(
    Effect.gen(function* stayedUp() {
      yield* setTime(DAY_1);
      yield* process(
        job,
        state,
        checks,
        Effect.gen(function* connected() {
          yield* call(job.spec, tick(DAY_1), fromCron(job));
          // The engine restarts over day 2's 04:00: no tick comes.
          yield* setTime("2026-12-02T03:59:30Z");
          yield* settled;
          assert.equal(runs.length, 1);
          yield* TestClock.adjust("1 minute");
          yield* settled;
          yield* TestClock.adjust("10 minutes");
          yield* settled;
        })
      );
    })
  );
  assert.deepEqual(runs, [
    "2026-12-01T04:00:00.000Z",
    "2026-12-02T04:00:00.000Z missed",
  ]);
  assert.ok(checks.filter(isCheck).length >= 3);
});

test("a check that finds nothing missed runs nothing and writes nothing", async () => {
  const state = memoryState();
  const runs: string[] = [];
  const job = dailyJob(runs);
  const outcome = await onTestClock(
    Effect.gen(function* nothing() {
      yield* setTime("2026-12-02T05:00:00Z");
      return yield* process(
        job,
        state,
        [],
        Effect.gen(function* checks() {
          // No record yet: a check never writes the first one.
          const first = yield* call(job.spec, { catchUp: true });
          const none = yield* call(stateGet, record);
          yield* setTime(DAY_3);
          yield* settled;
          yield* call(job.spec, tick(DAY_3), fromCron(job));
          yield* setTime("2026-12-03T23:00:00Z");
          yield* settled;
          const later = yield* call(job.spec, { catchUp: true });
          return { first, later, none, stored: yield* call(stateGet, record) };
        })
      );
    })
  );
  assert.equal(outcome.first.skipped, "nothing missed");
  assert.equal(outcome.none, null);
  assert.equal(outcome.later.skipped, "nothing missed");
  assert.equal(outcome.stored, "2026-12-03T04:00:00.000Z");
  assert.deepEqual(runs, ["2026-12-03T04:00:00.000Z"]);
});

test("a fire younger than the grace is left to its tick; one before the observer is not", async () => {
  const state = memoryState();
  const runs: string[] = [];
  const job = dailyJob(runs);
  const check = await onTestClock(
    Effect.gen(function* grace() {
      yield* setTime(DAY_1);
      return yield* process(
        job,
        state,
        [],
        Effect.gen(function* stayedUp() {
          yield* call(job.spec, tick(DAY_1), fromCron(job));
          // Up all along: 3 s after day 2's fire its tick is still on the way.
          yield* setTime("2026-12-02T04:00:03Z");
          yield* settled;
          const early = yield* call(job.spec, { catchUp: true });
          yield* call(job.spec, tick(DAY_2), fromCron(job));
          return early;
        })
      );
    })
  );
  assert.equal(check.skipped, "nothing missed");
  // Started 3 s after day 3's fire: no tick can come for it, so the start catches it up.
  await onTestClock(
    Effect.gen(function* restarted() {
      yield* setTime("2026-12-03T04:00:03Z");
      yield* process(job, state, [], Effect.void);
    })
  );
  assert.deepEqual(runs, [
    "2026-12-01T04:00:00.000Z",
    "2026-12-02T04:00:00.000Z",
    "2026-12-03T04:00:00.000Z missed",
  ]);
});

// A late tick of the fire a catch-up is running, a second check, and the next fire, all while it runs.
const whileCatchingUp = async (overlap: "allow" | "skip") => {
  const state = memoryState();
  const runs: string[] = [];
  const hold = Deferred.makeUnsafe<boolean>();
  const job = dailyJob(runs, overlap, hold);
  const outcome = await onTestClock(
    Effect.gen(function* concurrent() {
      yield* setTime(DAY_1);
      yield* process(
        job,
        state,
        [],
        call(job.spec, tick(DAY_1), fromCron(job))
      );
      yield* setTime("2026-12-02T04:00:30Z");
      // The start check is running day 2's catch-up, and holds it until released.
      const catchingUp = until(
        "the check at start to run the catch-up",
        () => runs.at(-1) === "2026-12-02T04:00:00.000Z missed",
        () => runs
      );
      return yield* process(
        job,
        state,
        [],
        Effect.gen(function* duringCatchUp() {
          const [lateTick, check] = yield* Effect.all(
            [
              call(job.spec, tick(DAY_2), fromCron(job)),
              call(job.spec, { catchUp: true }),
            ],
            { concurrency: 2 }
          );
          yield* setTime(DAY_3);
          const next = yield* call(job.spec, tick(DAY_3), fromCron(job));
          yield* Deferred.succeed(hold, true);
          // The catch-up's invocation ends before the worker closes (its shutdown waits on the clock).
          yield* until("the catch-up to end", checksAnswered, () => checkCalls);
          return { check, lateTick, next };
        }),
        undefined,
        catchingUp
      );
    })
  );
  const caughtUp = runs.filter((run) => run.endsWith("missed"));
  assert.deepEqual(caughtUp, ["2026-12-02T04:00:00.000Z missed"], overlap);
  assert.equal(outcome.lateTick.skipped, "already handled", overlap);
  assert.notEqual(outcome.check.ran, true, overlap);
  // In "skip" mode the next fire meets the running catch-up and is skipped, as any overlap is.
  assert.equal(
    outcome.next.skipped,
    overlap === "skip" ? "previous run still running" : undefined,
    overlap
  );
};

test("ticks and checks that arrive while a catch-up runs do not run it again", async () => {
  await whileCatchingUp("allow");
});

test("in skip mode the next fire meets a running catch-up as any overlap", async () => {
  await whileCatchingUp("skip");
});

// The record as it stands, read from inside a process.
const recordReaches = (at: string) =>
  Effect.gen(function* reading() {
    const context = yield* Effect.context<IIIWorker>();
    yield* until(
      `the record to reach ${at}`,
      call(stateGet, record).pipe(
        Effect.map((stored) => stored === at),
        Effect.orDie,
        Effect.provide(context)
      )
    );
  });

test("checks made while a catch-up runs leave one catch-up, for the latest fire missed", async () => {
  const state = memoryState();
  const runs: string[] = [];
  const hold = Deferred.makeUnsafe<boolean>();
  const job = dailyJob(runs, "skip", hold);
  const later = await onTestClock(
    Effect.gen(function* pileUp() {
      yield* setTime(DAY_1);
      yield* process(
        job,
        state,
        [],
        call(job.spec, tick(DAY_1), fromCron(job))
      );
      yield* setTime("2026-12-02T04:00:30Z");
      // The start check runs day 2's catch-up and holds it until released.
      const catchingUp = until(
        "the check at start to run the catch-up",
        () => runs.at(-1) === "2026-12-02T04:00:00.000Z missed",
        () => runs
      );
      return yield* process(
        job,
        state,
        [],
        Effect.gen(function* checksMeanwhile() {
          // The check loop waits for the start check, so these checks are sent by hand: the first
          // claims day 3 and waits for the run in progress, the second claims day 4 meanwhile.
          yield* setTime("2026-12-03T04:00:30Z");
          const first = yield* Effect.forkChild(
            call(job.spec, { catchUp: true })
          );
          yield* recordReaches("2026-12-03T04:00:00.000Z");
          yield* setTime("2026-12-04T04:00:30Z");
          const next = yield* Effect.forkChild(
            call(job.spec, { catchUp: true })
          );
          yield* recordReaches("2026-12-04T04:00:00.000Z");
          yield* Deferred.succeed(hold, true);
          // The waiting check runs the latest fire claimed meanwhile.
          assert.deepEqual(yield* Fiber.join(first), {
            ran: true,
            scheduled: "2026-12-04T04:00:00.000Z",
          });
          yield* until(
            "the catch-ups to end",
            checksAnswered,
            () => checkCalls
          );
          return yield* Fiber.join(next);
        }).pipe(
          // Released on any exit, so a failure ends the test instead of holding its shutdown.
          Effect.ensuring(Deferred.succeed(hold, true))
        ),
        undefined,
        catchingUp
      );
    })
  );
  assert.equal(later.skipped, "a waiting catch-up runs it");
  assert.deepEqual(runs, [
    "2026-12-01T04:00:00.000Z",
    "2026-12-02T04:00:00.000Z missed",
    "2026-12-04T04:00:00.000Z missed",
  ]);
});

test("a tick that meets a running run still has the fire it found missed run, once", async () => {
  const state = memoryState();
  const runs: string[] = [];
  const hold = Deferred.makeUnsafe<boolean>();
  const job = dailyJob(runs, "skip", hold);
  const fire = await onTestClock(
    Effect.gen(function* tickMeetsRun() {
      yield* setTime(DAY_1);
      yield* process(
        job,
        state,
        [],
        call(job.spec, tick(DAY_1), fromCron(job))
      );
      yield* setTime("2026-12-02T04:00:30Z");
      const catchingUp = until(
        "the check at start to run the catch-up",
        () => runs.at(-1) === "2026-12-02T04:00:00.000Z missed",
        () => runs
      );
      return yield* process(
        job,
        state,
        [],
        Effect.gen(function* tickMeanwhile() {
          // Day 3 went by unseen; day 4's tick finds it missed while day 2's catch-up runs.
          yield* setTime(DAY_4);
          const tickCall = yield* Effect.forkChild(
            call(job.spec, tick(DAY_4), fromCron(job))
          );
          yield* recordReaches("2026-12-04T04:00:00.000Z");
          yield* Deferred.succeed(hold, true);
          const answer = yield* Fiber.join(tickCall);
          yield* until(
            "the catch-ups to end",
            checksAnswered,
            () => checkCalls
          );
          return answer;
        }).pipe(
          // Released on any exit, so a failure ends the test instead of holding its shutdown.
          Effect.ensuring(Deferred.succeed(hold, true))
        ),
        undefined,
        catchingUp
      );
    })
  );
  // Its own fire met the run and was skipped; it waited and ran the fire it found missed.
  assert.deepEqual(fire, { ran: true, scheduled: "2026-12-03T04:00:00.000Z" });
  assert.deepEqual(runs, [
    "2026-12-01T04:00:00.000Z",
    "2026-12-02T04:00:00.000Z missed",
    "2026-12-03T04:00:00.000Z missed",
  ]);
});

// A tick records its fire as handled before it takes the run gate, so a check that held the gate
// while it only read the record would make the fire skip and never run.
test("a tick that meets a check which finds nothing missed still runs its fire", async () => {
  const state = memoryState();
  const runs: string[] = [];
  const job = dailyJob(runs);
  let armed = false;
  const reading = Deferred.makeUnsafe<boolean>();
  const release = Deferred.makeUnsafe<boolean>();
  // Holds the next read of the record, the check's, until released.
  const holdRead: Intercept = (made, proceed) => {
    if (!armed || made.functionId !== stateGet.id) {
      return proceed;
    }
    armed = false;
    return Deferred.succeed(reading, true).pipe(
      Effect.andThen(Deferred.await(release)),
      Effect.andThen(proceed)
    );
  };
  const outcome = await onTestClock(
    Effect.gen(function* tickDuringCheck() {
      yield* setTime(DAY_1);
      return yield* process(
        job,
        state,
        [],
        Effect.gen(function* checkThenTick() {
          yield* call(job.spec, tick(DAY_1), fromCron(job));
          yield* setTime(DAY_2);
          yield* settled;
          // The minute's check, at the moment of day 2's fire: nothing is missed yet.
          armed = true;
          const check = yield* Effect.forkChild(
            call(job.spec, { catchUp: true })
          );
          yield* Deferred.await(reading);
          const fire = yield* call(job.spec, tick(DAY_2), fromCron(job));
          yield* Deferred.succeed(release, true);
          return { check: yield* Fiber.join(check), fire };
        }),
        holdRead
      );
    })
  );
  assert.equal(outcome.check.skipped, "nothing missed");
  assert.deepEqual(outcome.fire, {
    ran: true,
    scheduled: "2026-12-02T04:00:00.000Z",
  });
  assert.deepEqual(runs, [
    "2026-12-01T04:00:00.000Z",
    "2026-12-02T04:00:00.000Z",
  ]);
});

test("a tick that arrives while a check claims a missed fire runs, and the missed fire runs once", async () => {
  const state = memoryState();
  const runs: string[] = [];
  const job = dailyJob(runs);
  let armed = false;
  const claiming = Deferred.makeUnsafe<boolean>();
  const release = Deferred.makeUnsafe<boolean>();
  // Holds the next claim of the record, the check's, until released.
  const holdClaim: Intercept = (made, proceed) => {
    if (!armed || made.functionId !== stateSwap.id) {
      return proceed;
    }
    armed = false;
    return Deferred.succeed(claiming, true).pipe(
      Effect.andThen(Deferred.await(release)),
      Effect.andThen(proceed)
    );
  };
  await onTestClock(
    Effect.gen(function* tickDuringClaim() {
      yield* setTime(DAY_1);
      yield* process(
        job,
        state,
        [],
        Effect.gen(function* claimThenTick() {
          yield* call(job.spec, tick(DAY_1), fromCron(job));
          // The check the clock wakes on day 3 finds day 2 missed and is held as it claims it.
          armed = true;
          yield* setTime(DAY_3);
          yield* Deferred.await(claiming);
          const fire = yield* call(job.spec, tick(DAY_3), fromCron(job));
          yield* Deferred.succeed(release, true);
          yield* settled;
          assert.equal(fire.ran, true);
        }),
        holdClaim
      );
    })
  );
  assert.deepEqual(runs, [
    "2026-12-01T04:00:00.000Z",
    "2026-12-02T04:00:00.000Z missed",
    "2026-12-03T04:00:00.000Z",
  ]);
});

test("an unreadable record counts as none, with one warning, and the fire runs", async () => {
  const state = memoryState();
  const runs: string[] = [];
  const job = dailyJob(runs);
  const events: WideEvent[] = [];
  await onTestClock(
    Effect.gen(function* corrupt() {
      yield* setTime(DAY_1);
      yield* process(
        job,
        state,
        events,
        Effect.gen(function* withJunk() {
          yield* call(stateSet, { ...record, value: { version: 9 } });
          yield* call(job.spec, { catchUp: true });
          yield* call(job.spec, tick(DAY_1), fromCron(job));
          assert.equal(
            yield* call(stateGet, record),
            "2026-12-01T04:00:00.000Z"
          );
        })
      );
    })
  );
  assert.deepEqual(runs, ["2026-12-01T04:00:00.000Z"]);
  // Warned once, by the check that met it first; the tick that replaced it did not warn again.
  assert.equal(events.filter((event) => event.level === "warn").length, 1);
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
