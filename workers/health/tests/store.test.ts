// The layer on a test worker, with iii's database worker played by node:sqlite: records handed in
// and read back in canonical units, days chosen by priority, sleep, changes and deletions. No
// engine.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

import { Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import {
  CallFailed,
  call,
  CurrentInvocation,
  defineFunction,
  implement,
  serve,
  testLayer,
} from "iii-effect";
import { layer as sqlClient } from "iii-effect-adapters/sql-client";
import { databaseInMemory } from "iii-effect-adapters/testing/database";
import { test } from "vitest";

import {
  GOOGLE_HEALTH_SET_UP_URL,
  changed,
  sourceChanged,
  coverage,
  forgetEverything,
  forgetSource,
  ingest,
  listChanges,
  listDays,
  listSamples,
  listSleep,
  sleepStats,
  listSources,
  listWorkouts,
  PullRefused,
  pullContract,
  sync,
} from "../src/contracts.ts";
import type {
  Changed,
  HealthRecord,
  PullOutput,
  SampleRecord,
} from "../src/contracts.ts";
import {
  forgetEverythingLive,
  forgetSourceLive,
  ingestLive,
  reads,
} from "../src/functions.ts";
import type { Building } from "../src/read.ts";
import { settings } from "../src/settings.ts";
import type { Settings } from "../src/settings.ts";
import { listSleepLive, sleepStatsLive } from "../src/sleep.ts";
import { migrate } from "../src/store.ts";
import { listFunctions, syncLive } from "../src/sync.ts";

const defaults: Settings = {
  page_size: 1000,
  pages_per_sync: 5,
  // The mat and scale first for sleep and body, the band first for activity and heart.
  priority: {
    default: ["withings", "google-health"],
    heart_rate: ["google-health", "withings"],
    steps: ["google-health", "withings"],
  },
  sleep_need_minutes: 480,
  sleep_repay_cap_minutes: 60,
  sleep_repay_ratio: 0.7,
  sync_every_minutes: 60,
  time_zone: "Europe/Berlin",
};

type IngestInput = Parameters<typeof ingestLive.handler>[0];

/**
 * health::ingest as the worker `provider` calls it. The test engine names every caller after its
 * one worker, so a test-only function runs ingest's handler with the caller it is given.
 */
const pushAs = defineFunction({
  description:
    "Calls health::ingest's handler as the named worker. Tests only.",
  error: ingest.error ?? Schema.Never,
  id: "test::push",
  input: Schema.Struct({ batch: ingest.input, provider: Schema.String }),
  output: ingest.output,
});

const pushAsLive = implement(pushAs, ({ batch, provider }) =>
  ingestLive.handler(batch).pipe(
    Effect.provideService(CurrentInvocation, {
      caller: { function: undefined, invocation: undefined, worker: provider },
      functionId: "health::ingest",
      invocationId: "test",
      recognised: Effect.succeed("recognised" as const),
      within: undefined,
    })
  )
);

const ingestAs = (provider: string, batch: IngestInput) =>
  call(pushAs, { batch, provider });

interface Setup {
  /** Functions the engine lists beside the pulls served, such as one whose worker is gone. */
  readonly visible?: () => boolean;
  /** The engine doesn't answer when asked for its functions. */
  readonly silent?: () => boolean;
  readonly listed?: readonly string[];
  readonly pulls?: Record<
    string,
    (input: { cursor?: string }) => Effect.Effect<PullOutput, PullRefused>
  >;
  readonly settings?: Partial<Settings>;
  /** The code a raise of health::on-changed fails with, as the engine answers it; none unless given. */
  readonly raiseFails?: string;
}

const setup = (options: Setup = {}) => {
  const events: WideEvent[] = [];
  const announced: Changed[] = [];
  const transitions: boolean[] = [];
  /** How each raise of health::on-changed asked to run. */
  const dispatched: (string | undefined)[] = [];
  const database = databaseInMemory();
  const pulls = Object.entries(options.pulls ?? {}).map(([provider, answer]) =>
    implement(pullContract(provider), (input) => answer(input))
  );
  const listed = [
    ...Object.keys(options.pulls ?? {}).map(
      (provider) => `${provider}::health::pull`
    ),
    ...(options.listed ?? []),
    "health::ingest",
  ];
  const functions = serve(
    implement(listFunctions, () =>
      options.silent?.() === true
        ? Effect.die("no answer")
        : Effect.succeed({
            functions: (options.visible?.() === false ? [] : listed).map(
              (function_id) => ({ function_id })
            ),
          })
    ),
    ...reads,
    listSleepLive,
    sleepStatsLive,
    ingestLive,
    pushAsLive,
    forgetSourceLive,
    forgetEverythingLive,
    syncLive,
    implement(sourceChanged, (input) =>
      Effect.sync(() => {
        transitions.push(input.failed);
        return input;
      })
    ),
    implement(changed, (input) =>
      Effect.sync(() => {
        announced.push(input);
        return input;
      })
    ),
    ...pulls
  );
  const live = functions.pipe(
    Layer.provideMerge(sqlClient()),
    Layer.provideMerge(database.layer),
    Layer.provideMerge(settings.of({ ...defaults, ...options.settings })),
    Layer.provideMerge(
      testLayer({
        intercept: (made, proceed) => {
          if (made.functionId !== changed.id) {
            return proceed;
          }
          dispatched.push(made.dispatch);
          assert.equal(made.dispatch, "remote");
          const { raiseFails } = options;
          return raiseFails === undefined
            ? proceed
            : Effect.fail(
                new CallFailed({
                  code: raiseFails,
                  functionId: made.functionId,
                  message: "the engine did not take the event",
                })
              );
        },
        name: "health",
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  type Provided = Layer.Success<typeof live>;
  const run = async <A, E>(effect: Effect.Effect<A, E, Provided>) =>
    await Effect.runPromise(
      Effect.result(Effect.andThen(Effect.orDie(migrate), effect)).pipe(
        Effect.provide(live)
      )
    );
  const value = async <A, E>(effect: Effect.Effect<A, E, Provided>) => {
    const result = await run(effect);
    if (result._tag === "Failure") {
      assert.fail(`expected success, got ${JSON.stringify(result.failure)}`);
    }
    return result.success;
  };
  return { announced, database, dispatched, events, run, transitions, value };
};

const weight = (
  key: string,
  start: string,
  value: number,
  unit?: string
): HealthRecord => {
  const record: Building<SampleRecord> = {
    key,
    kind: "weight",
    origin: { device: "Body+" },
    start,
    type: "sample",
    value,
  };
  if (unit !== undefined) {
    record.unit = unit;
  }
  return record;
};

const steps = (
  key: string,
  start: string,
  end: string,
  value: number,
  device: string
): HealthRecord => ({
  end,
  key,
  kind: "steps",
  offset: 60,
  origin: { device },
  start,
  type: "sample",
  value,
});

test("samples come back in the kind's own unit, on the day the person lived them", async () => {
  const { value } = setup();
  const kept = await value(
    ingestAs("withings", {
      records: [
        weight("w1", "2026-12-01T06:30:00Z", 70),
        weight("w2", "2026-12-02T23:30:00Z", 154.32, "lb"),
      ],
    })
  );
  assert.equal(kept.changed, 2);
  assert.deepEqual(kept.refused, []);
  const page = await value(
    call(listSamples, { from: "2026-12-01", kind: "weight", to: "2026-12-31" })
  );
  assert.equal(page.unit, "kg");
  assert.deepEqual(
    page.samples.map((sample) => [
      sample.date,
      Math.round(sample.value * 100) / 100,
      sample.offset,
    ]),
    // 23:30 UTC is half past midnight the next day in Berlin.
    [
      ["2026-12-01", 70, 60],
      ["2026-12-03", 70, 60],
    ]
  );
});

test("handing the same records in again changes nothing; a different value is one change", async () => {
  const { value } = setup();
  const records = [weight("w1", "2026-12-01T06:30:00Z", 70)];
  await value(
    ingestAs("withings", {
      records,
    })
  );
  const again = await value(
    ingestAs("withings", {
      records,
    })
  );
  assert.equal(again.changed, 0);
  const moved = await value(
    ingestAs("withings", {
      records: [weight("w1", "2026-12-01T06:30:00Z", 71)],
    })
  );
  assert.equal(moved.changed, 1);
});

test("a record in a unit its kind does not take is refused by its place, the rest kept", async () => {
  const { value } = setup();
  const kept = await value(
    ingestAs("withings", {
      records: [
        weight("w1", "2026-12-01T06:30:00Z", 70, "furlong"),
        weight("w2", "2026-12-01T07:00:00Z", 70),
      ],
    })
  );
  assert.equal(kept.changed, 1);
  assert.equal(kept.refused.length, 1);
  assert.equal(kept.refused[0]?.index, 0);
  assert.match(
    kept.refused[0]?.reason ?? "",
    /weight is not given in furlong/u
  );
});

test("a day's steps come from the provider first in priority, never two added together", async () => {
  const { value } = setup();
  await value(
    ingestAs("google-health", {
      records: [
        steps(
          "g1",
          "2026-12-01T08:00:00Z",
          "2026-12-01T09:00:00Z",
          4000,
          "Fitbit Air"
        ),
        steps(
          "g2",
          "2026-12-01T12:00:00Z",
          "2026-12-01T13:00:00Z",
          3000,
          "Fitbit Air"
        ),
      ],
    })
  );
  await value(
    ingestAs("withings", {
      records: [
        {
          date: "2026-12-01",
          kind: "steps",
          origin: { device: "ScanWatch" },
          type: "daily",
          value: 9000,
        },
      ],
    })
  );
  const { days } = await value(
    call(listDays, { from: "2026-12-01", kinds: ["steps"], to: "2026-12-01" })
  );
  assert.equal(days.length, 1);
  assert.equal(days[0]?.value, 7000);
  assert.deepEqual(
    days[0]?.sources.map((one) => [one.from, one.value, one.count]),
    [
      ["samples", 7000, 2],
      ["daily", 9000, 0],
    ]
  );
  const { sources } = await value(call(listSources, {}));
  const fitbit = sources.find((one) => one.device === "Fitbit Air");
  assert.equal(days[0]?.source, fitbit?.id);
});

test("body measures take the day's last reading; the priority setting can be changed", async () => {
  const { value } = setup({
    settings: { priority: { default: ["google-health", "withings"] } },
  });
  await value(
    ingestAs("withings", {
      records: [
        weight("w1", "2026-12-01T06:00:00Z", 70),
        weight("w2", "2026-12-01T18:00:00Z", 71),
      ],
    })
  );
  await value(
    ingestAs("google-health", {
      records: [
        {
          key: "g1",
          kind: "weight",
          origin: { device: "Aria" },
          start: "2026-12-01T07:00:00Z",
          type: "sample",
          value: 69,
        },
      ],
    })
  );
  const { days } = await value(
    call(listDays, { from: "2026-12-01", kinds: ["weight"], to: "2026-12-01" })
  );
  assert.equal(days[0]?.value, 69);
  assert.deepEqual(
    days[0]?.sources.map((one) => one.value).toSorted((a, b) => a - b),
    [69, 71]
  );
});

test("sleep: stage seconds from spans, the night's date, and the mat chosen over the band", async () => {
  const { value } = setup();
  await value(
    ingestAs("withings", {
      records: [
        {
          details: { snoring: 600 },
          end: "2026-12-02T06:00:00Z",
          key: "s1",
          origin: { device: "Sleep Analyzer" },
          score: 81,
          stages: [],
          stage_seconds: { awake: 1200, deep: 5400, light: 14_400, rem: 5400 },
          start: "2026-12-01T22:00:00Z",
          time_zone: "Europe/Berlin",
          type: "sleep",
        },
      ],
    })
  );
  await value(
    ingestAs("google-health", {
      records: [
        {
          end: "2026-12-02T05:50:00Z",
          key: "g1",
          origin: { device: "Fitbit Air" },
          stages: [
            {
              end: "2026-12-02T02:00:00Z",
              stage: "light",
              start: "2026-12-01T22:10:00Z",
            },
            {
              end: "2026-12-02T03:00:00Z",
              stage: "deep",
              start: "2026-12-02T02:00:00Z",
            },
            {
              end: "2026-12-02T05:50:00Z",
              stage: "rem",
              start: "2026-12-02T03:00:00Z",
            },
          ],
          start: "2026-12-01T22:10:00Z",
          type: "sleep",
        },
      ],
    })
  );
  const { sessions } = await value(
    call(listSleep, { from: "2026-12-02", stages: true, to: "2026-12-02" })
  );
  assert.equal(sessions.length, 2);
  const mat = sessions.find((one) => one.key === "s1");
  const band = sessions.find((one) => one.key === "g1");
  assert.equal(mat?.chosen, true);
  assert.equal(band?.chosen, false);
  assert.equal(mat?.asleep_seconds, 25_200);
  assert.equal(mat?.score, 81);
  assert.deepEqual(mat?.details, { snoring: 600 });
  assert.equal(band?.stage_seconds.deep, 3600);
  assert.equal(band?.stages?.length, 3);
  assert.equal(band?.date, "2026-12-02");
});

test("changes since a cursor name each record's day and kind, deletions included, oldest first", async () => {
  const { value } = setup();
  const first = await value(
    ingestAs("withings", {
      records: [
        weight("w1", "2026-12-01T06:30:00Z", 70),
        weight("w2", "2026-12-02T06:30:00Z", 70),
      ],
    })
  );
  const all = await value(call(listChanges, {}));
  assert.equal(all.changes.length, 2);
  assert.equal(all.cursor, first.cursor);
  await value(
    ingestAs("withings", {
      records: [{ key: "w2", of: "sample", type: "deleted" }],
    })
  );
  const since = await value(call(listChanges, { after: all.cursor }));
  assert.deepEqual(
    since.changes.map((change) => [
      change.key,
      change.deleted,
      change.date,
      change.kind,
    ]),
    [["w2", true, "2026-12-02", "weight"]]
  );
  const page = await value(
    call(listSamples, { from: "2026-12-01", kind: "weight", to: "2026-12-31" })
  );
  assert.deepEqual(
    page.samples.map((sample) => sample.date),
    ["2026-12-01"]
  );
  const paged = await value(call(listChanges, { limit: 1 }));
  assert.equal(paged.changes.length, 1);
  assert.equal(paged.more, true);
});

test("days handed in whole delete what the source no longer has for them, and nothing else", async () => {
  const { value } = setup();
  await value(
    ingestAs("google-health", {
      records: [
        steps(
          "a",
          "2026-12-01T08:00:00Z",
          "2026-12-01T09:00:00Z",
          100,
          "Fitbit Air"
        ),
        steps(
          "b",
          "2026-12-01T10:00:00Z",
          "2026-12-01T11:00:00Z",
          200,
          "Fitbit Air"
        ),
        steps(
          "c",
          "2026-12-05T10:00:00Z",
          "2026-12-05T11:00:00Z",
          300,
          "Fitbit Air"
        ),
      ],
    })
  );
  const again = await value(
    ingestAs("google-health", {
      complete: [
        { from: "2026-12-01", kind: "steps", of: "sample", to: "2026-12-02" },
      ],
      records: [
        steps(
          "a",
          "2026-12-01T08:00:00Z",
          "2026-12-01T09:00:00Z",
          100,
          "Fitbit Air"
        ),
      ],
    })
  );
  assert.equal(again.changed, 1);
  const page = await value(
    call(listSamples, { from: "2026-12-01", kind: "steps", to: "2026-12-31" })
  );
  assert.deepEqual(
    page.samples.map((sample) => sample.value),
    [100, 300]
  );
});

test("a change is announced on health::on-changed with kinds and days, never a value", async () => {
  const { announced, dispatched, events, value } = setup();
  await value(
    ingestAs("withings", {
      records: [weight("w1", "2026-12-01T06:30:00Z", 70.4)],
    })
  );
  assert.deepEqual(dispatched, ["remote"]);
  assert.equal(announced.length, 1);
  assert.deepEqual(
    { ...announced[0], after: undefined, cursor: undefined },
    {
      after: undefined,
      changed: 1,
      cursor: undefined,
      first: "2026-12-01",
      kinds: ["weight"],
      last: "2026-12-01",
      provider: "withings",
    }
  );
  const text = JSON.stringify(events);
  assert.ok(!text.includes("70.4"), "a value reached a wide event");
  assert.ok(!text.includes("Body+"), "a device reached a wide event");
});

/** One ingest while every raise of health::on-changed fails with `code`. */
const ingestWhileRaiseFails = async (code: string) => {
  const { announced, dispatched, events, value } = setup({ raiseFails: code });
  const kept = await value(
    ingestAs("withings", {
      records: [weight("w1", "2026-12-01T06:30:00Z", 70.4)],
    })
  );
  assert.equal(kept.changed, 1);
  assert.deepEqual(dispatched, ["remote"]);
  assert.equal(announced.length, 0);
  const { changes } = await value(call(listChanges, {}));
  assert.deepEqual(
    changes.map((change) => change.key),
    ["w1"]
  );
  const failed = events.find(
    (event) => event.action === "test::push" && "health" in event
  );
  assert.partialDeepStrictEqual(failed, {
    health: { on_changed: { code, raised: false } },
  });
};

test("a raise that times out keeps the write, and says so on the wide event", async () => {
  await ingestWhileRaiseFails("TIMEOUT");
});

test("a raise the engine refuses keeps the write, and says so on the wide event", async () => {
  await ingestWhileRaiseFails("FORBIDDEN");
});

test("sync pulls each source from its kept cursor until it has no more, and says why one failed", async () => {
  const cursors: (string | undefined)[] = [];
  const { value } = setup({
    pulls: {
      "google-health": () =>
        Effect.fail(
          new PullRefused({
            reason: "Google needs a sign-in",
            sign_in_url:
              "https://example.com/connect/start?service=google-health",
          })
        ),
      withings: ({ cursor }) =>
        Effect.sync(() => {
          cursors.push(cursor);
          const page = Number(cursor ?? "0");
          return {
            account: "personal",
            cursor: String(page + 1),
            more: page < 1,
            records: [
              weight(`w${page}`, `2026-12-0${page + 1}T06:00:00Z`, 70 + page),
            ],
          };
        }),
    },
  });
  const first = await value(call(sync, {}));
  assert.deepEqual(
    first.pulled.map((one) => [
      one.provider,
      one.status,
      one.pages,
      one.changed,
    ]),
    [
      ["google-health", "failed", 0, 0],
      ["withings", "done", 2, 2],
    ]
  );
  assert.equal(
    first.pulled[0]?.sign_in_url,
    "https://example.com/connect/start?service=google-health"
  );
  await value(call(sync, { providers: ["withings"] }));
  assert.deepEqual(cursors, [undefined, "1", "2"]);
  const { sources } = await value(call(listSources, { provider: "withings" }));
  assert.equal(sources[0]?.account, "personal");
});

test("sync carries Google's fixed setup page separately and keeps the connect link dynamic", async () => {
  const connectUrl = "https://engine.example.com/connect/start?state=dynamic";
  const { value } = setup({
    pulls: {
      "google-health": () =>
        Effect.fail(
          new PullRefused({
            reason: "Google Health has not been set up",
            set_up_url: GOOGLE_HEALTH_SET_UP_URL,
            sign_in_url: connectUrl,
          })
        ),
    },
  });
  const result = await value(call(sync, {}));
  assert.equal(result.pulled[0]?.set_up_url, GOOGLE_HEALTH_SET_UP_URL);
  assert.equal(result.pulled[0]?.sign_in_url, connectUrl);
});

test("a source listed but not running is a failed pull with that reason, not a failed sync", async () => {
  const { value } = setup({ listed: ["gone::health::pull"] });
  const result = await value(call(sync, {}));
  assert.deepEqual(
    result.pulled.map((one) => [one.provider, one.status]),
    [["gone", "failed"]]
  );
  assert.match(
    result.pulled[0]?.reason ?? "",
    /not running|not found|function/iu
  );
});

test("coverage says which source has what for which days; forgetting a source deletes it all", async () => {
  const { announced, value } = setup();
  await value(
    ingestAs("apple-health", {
      records: [
        steps(
          "a1",
          "2019-03-01T08:00:00Z",
          "2019-03-01T09:00:00Z",
          100,
          "Apple Watch"
        ),
        steps(
          "a2",
          "2021-07-01T08:00:00Z",
          "2021-07-01T09:00:00Z",
          100,
          "Apple Watch"
        ),
        {
          activity: "running",
          end: "2020-05-01T07:30:00Z",
          key: "r1",
          origin: { device: "Apple Watch" },
          start: "2020-05-01T07:00:00Z",
          type: "workout",
        },
      ],
    })
  );
  const { covered } = await value(call(coverage, { provider: "apple-health" }));
  assert.deepEqual(
    covered.map((one) => [one.of, one.first, one.last, one.days, one.count]),
    [
      ["steps", "2019-03-01", "2021-07-01", 2, 2],
      ["workout", "2020-05-01", "2020-05-01", 1, 1],
    ]
  );
  const { workouts } = await value(
    call(listWorkouts, { from: "2020-01-01", to: "2020-12-31" })
  );
  assert.equal(workouts[0]?.activity, "running");
  const gone = await value(call(forgetSource, { provider: "apple-health" }));
  assert.equal(gone.deleted, 3);
  assert.deepEqual(announced.at(-1)?.kinds, ["steps", "workout"]);
  const after = await value(call(coverage, { provider: "apple-health" }));
  assert.deepEqual(after.covered, []);
});

/** A night of light sleep at the mat, in Berlin, ending on a December day. */
const night = (
  day: number,
  bed: string,
  wake: string,
  asleepHours: number
) => ({
  end: `2026-12-${String(day).padStart(2, "0")}T${wake}:00Z`,
  key: `n${day}`,
  origin: { device: "Sleep Analyzer" },
  stage_seconds: { light: asleepHours * 3600 },
  stages: [],
  start: `2026-12-${String(day - 1).padStart(2, "0")}T${bed}:00Z`,
  time_zone: "Europe/Berlin",
  type: "sleep" as const,
});

test("sleep stats: debt against the need, bed and wake across midnight, regularity, per window", async () => {
  const { value } = setup();
  await value(
    ingestAs("withings", {
      records: [
        // Bed at 23:30 and 00:30 Berlin time; 7 and 7.5 hours asleep against a need of 8.
        night(10, "22:30", "06:30", 7),
        { ...night(11, "23:30", "06:30", 7.5), start: "2026-12-10T23:30:00Z" },
      ],
    })
  );
  const { windows } = await value(
    call(sleepStats, { date: "2026-12-11", windows: [1, 14] })
  );
  assert.deepEqual(windows[0], {
    asleep_minutes: 450,
    bedtime: "00:30",
    days: 1,
    debt_minutes: 30,
    from: "2026-12-11",
    in_bed_minutes: 420,
    need_minutes: 480,
    nights: 1,
    wake: "07:30",
  });
  assert.equal(windows[1]?.nights, 2);
  assert.equal(windows[1]?.debt_minutes, 90);
  assert.equal(windows[1]?.bedtime, "00:00");
  assert.equal(windows[1]?.bedtime_deviation_minutes, 30);
  assert.equal(windows[1]?.wake_deviation_minutes, 0);
  assert.equal(windows[1]?.regularity, 90);
  // 90 minutes extra repays 70% of it, capped at 60: the debt of 90 falls to 30.
  await value(
    ingestAs("withings", {
      records: [night(12, "21:00", "06:30", 9.5)],
    })
  );
  const later = await value(
    call(sleepStats, { date: "2026-12-12", windows: [14] })
  );
  assert.equal(later.windows[0]?.debt_minutes, 30);
});

test("two devices' days of one provider stay apart, and the day's value is one of them", async () => {
  const { value } = setup();
  await value(
    ingestAs("withings", {
      records: [
        {
          date: "2025-12-10",
          kind: "steps",
          origin: { device: "ScanWatch 2" },
          type: "daily",
          value: 8000,
        },
        {
          date: "2025-12-10",
          kind: "steps",
          origin: { device: "GoogleFit tracker" },
          type: "daily",
          value: 1209,
        },
      ],
    })
  );
  const { days } = await value(
    call(listDays, { from: "2025-12-10", kinds: ["steps"], to: "2025-12-10" })
  );
  assert.deepEqual(
    days[0]?.sources.map((one) => one.value).toSorted((a, b) => a - b),
    [1209, 8000]
  );
  assert.equal(days[0]?.value, 8000);
});

test("within a batch the last record for a key wins, a deletion included", async () => {
  const { value } = setup();
  await value(
    ingestAs("withings", {
      records: [weight("w1", "2026-12-01T06:30:00Z", 70)],
    })
  );
  await value(
    ingestAs("withings", {
      records: [
        { key: "w1", of: "sample", type: "deleted" },
        weight("w1", "2026-12-01T06:30:00Z", 71),
        weight("w2", "2026-12-01T07:30:00Z", 72),
        { key: "w2", of: "sample", type: "deleted" },
        // A refused record after a kept one changes nothing: w3 stays at 73.
        weight("w3", "2026-12-01T08:30:00Z", 73),
        weight("w3", "2026-12-01T08:30:00Z", 74, "furlong"),
      ],
    })
  );
  const page = await value(
    call(listSamples, { from: "2026-12-01", kind: "weight", to: "2026-12-01" })
  );
  assert.deepEqual(
    page.samples.map((sample) => sample.value),
    [71, 73]
  );
});

test("a window deletes only its own provider's records of its kind; a refused record keeps its copy", async () => {
  const { value } = setup();
  await value(
    ingestAs("google-health", {
      records: [
        steps(
          "a",
          "2026-12-01T08:00:00Z",
          "2026-12-01T09:00:00Z",
          100,
          "Fitbit Air"
        ),
        steps(
          "b",
          "2026-12-01T10:00:00Z",
          "2026-12-01T11:00:00Z",
          200,
          "Fitbit Air"
        ),
        {
          key: "hr",
          kind: "heart_rate",
          origin: { device: "Fitbit Air" },
          start: "2026-12-01T10:00:00Z",
          type: "sample",
          value: 60,
        },
      ],
    })
  );
  await value(
    ingestAs("withings", {
      records: [
        steps(
          "c",
          "2026-12-01T12:00:00Z",
          "2026-12-01T13:00:00Z",
          300,
          "ScanWatch"
        ),
      ],
    })
  );
  const again = await value(
    ingestAs("google-health", {
      complete: [
        { from: "2026-12-01", kind: "steps", of: "sample", to: "2026-12-01" },
      ],
      // b comes again in a unit steps does not take: refused, and its kept copy stays.
      records: [
        {
          end: "2026-12-01T11:00:00Z",
          key: "b",
          kind: "steps",
          origin: { device: "Fitbit Air" },
          start: "2026-12-01T10:00:00Z",
          type: "sample",
          unit: "km",
          value: 200,
        },
      ],
    })
  );
  assert.equal(again.refused.length, 1);
  const page = await value(
    call(listSamples, { from: "2026-12-01", kind: "steps", to: "2026-12-01" })
  );
  assert.deepEqual(
    page.samples.map((sample) => sample.value),
    [200, 300]
  );
  const heart = await value(
    call(listSamples, {
      from: "2026-12-01",
      kind: "heart_rate",
      to: "2026-12-01",
    })
  );
  assert.equal(heart.samples.length, 1);
});

test("bed and wake come from the moments of the spans, whatever their offsets", async () => {
  const { value } = setup();
  await value(
    ingestAs("health-connect", {
      records: [
        {
          end: "2026-10-25T07:00:00+01:00",
          key: "dst",
          stages: [
            // The night the clocks go back: 02:20 summer time (00:20 UTC) comes before 02:10
            // winter time (01:10 UTC), though it sorts after it as text.
            {
              end: "2026-10-25T02:10:00+01:00",
              stage: "light",
              start: "2026-10-25T02:20:00+02:00",
            },
            {
              end: "2026-10-25T06:30:00+01:00",
              stage: "deep",
              start: "2026-10-25T02:10:00+01:00",
            },
          ],
          start: "2026-10-25T02:00:00+02:00",
          time_zone: "Europe/Berlin",
          type: "sleep",
        },
      ],
    })
  );
  const { sessions } = await value(
    call(listSleep, { from: "2026-10-25", to: "2026-10-25" })
  );
  assert.equal(sessions[0]?.asleep_at, "2026-10-25T02:20:00+02:00");
  assert.equal(sessions[0]?.woke_at, "2026-10-25T06:30:00+01:00");
  assert.equal(sessions[0]?.interruptions, 0);
});

test("a call from no worker cannot hand records in: the provider is the caller", async () => {
  const { run } = setup();
  const result = await run(
    call(ingest, { records: [weight("w1", "2026-12-01T06:30:00Z", 70)] })
  );
  assert.ok(result._tag === "Failure");
  assert.match(String(result.failure), /no worker/u);
});

/** Every row of every table, as the database file holds it. */
const everything = (database: ReturnType<typeof databaseInMemory>) =>
  Object.fromEntries(
    [
      "samples",
      "dailies",
      "sleeps",
      "workouts",
      "sources",
      "feeds",
      "cursors",
      "deliveries",
      "pull_checks",
      "forgotten",
    ].map((table) => [
      table,
      database.main.prepare(`SELECT * FROM ${table}`).all(),
    ])
  );

test("a deleted record keeps its key and day for changes, and nothing of its value or times", async () => {
  const { database, value } = setup();
  await value(
    ingestAs("withings", {
      records: [weight("w1", "2026-12-01T06:30:00Z", 70.4)],
    })
  );
  await value(
    ingestAs("withings", {
      records: [{ key: "w1", of: "sample", type: "deleted" }],
    })
  );
  const [row] = everything(database).samples ?? [];
  assert.deepEqual(
    {
      date: row?.date,
      deleted: row?.deleted,
      end: row?.end_ms,
      key: row?.key,
      start: row?.start_ms,
      value: row?.value,
    },
    { date: "2026-12-01", deleted: 1, end: 0, key: "w1", start: 0, value: 0 }
  );
});

test("forgetting a provider deletes its rows, sources and cursor; changes say which days to read again", async () => {
  const { database, value } = setup();
  await value(
    ingestAs("apple-health", {
      records: [
        weight("a1", "2021-03-01T06:30:00Z", 80),
        weight("a2", "2021-04-01T06:30:00Z", 81),
      ],
    })
  );
  await value(
    ingestAs("withings", {
      records: [weight("w1", "2026-12-01T06:30:00Z", 70)],
    })
  );
  const { cursor } = await value(call(listChanges, {}));
  const gone = await value(call(forgetSource, { provider: "apple-health" }));
  assert.deepEqual([gone.deleted, gone.sources], [2, 1]);
  const left = everything(database);
  assert.equal(
    left.samples?.every((row) => row.value !== 80),
    true
  );
  assert.deepEqual(
    (left.samples ?? []).map((row) => row.key),
    ["w1"]
  );
  assert.equal((left.sources ?? []).length, 1);
  const since = await value(call(listChanges, { after: cursor }));
  assert.deepEqual(
    since.changes.map((change) => [
      change.type,
      change.date,
      change.to,
      change.key,
    ]),
    [["forgotten", "2021-03-01", "2021-04-01", ""]]
  );
});

test("forgetting everything leaves no record, source, device or position, only the days that were forgotten", async () => {
  const { database, run, value } = setup();
  await value(
    ingestAs("withings", {
      records: [
        weight("w1", "2026-12-01T06:30:00Z", 70.4),
        {
          end: "2026-12-02T06:00:00Z",
          key: "n1",
          origin: { device: "Sleep Analyzer" },
          stages: [],
          stage_seconds: { light: 20_000 },
          start: "2026-12-01T22:00:00Z",
          type: "sleep",
        },
      ],
    })
  );
  // The wrong words, as an outside caller could send them: refused before anything is deleted.
  const refused = await run(
    call(forgetEverything, JSON.parse('{"confirm":"forget"}'))
  );
  assert.equal(refused._tag, "Failure");
  const gone = await value(
    call(forgetEverything, { confirm: "forget everything" })
  );
  assert.equal(gone.deleted, 2);
  const left = everything(database);
  for (const table of [
    "samples",
    "dailies",
    "sleeps",
    "workouts",
    "sources",
    "feeds",
    "cursors",
    "deliveries",
    "pull_checks",
  ]) {
    assert.deepEqual(left[table], [], `${table} still holds rows`);
  }
  const text = JSON.stringify(left);
  assert.ok(!text.includes("70.4") && !text.includes("Sleep Analyzer"));
  // Nor in the file's free pages: deleted bytes are overwritten, not left for reuse.
  const [file] = database.main.prepare("PRAGMA database_list").all();
  const path = String(file?.file ?? "");
  const raw = [path, `${path}-wal`]
    .flatMap((one) =>
      existsSync(one) ? [readFileSync(one).toString("latin1")] : []
    )
    .join("");
  assert.ok(raw.length > 0);
  assert.equal(raw.includes("Sleep Analyzer"), false);
});

test("one read spans at most 400 days, so an answer stays bounded", async () => {
  const { run } = setup();
  const result = await run(
    call(listDays, { from: "2024-01-01", kinds: ["steps"], to: "2026-01-01" })
  );
  assert.ok(result._tag === "Failure");
  assert.match(String(result.failure), /at most 400/u);
});

test("with no priority set, a source's own figure for the day wins, then the most samples", async () => {
  const { value } = setup({ settings: { priority: { default: [] } } });
  await value(
    ingestAs("band", {
      records: [
        steps(
          "b1",
          "2026-12-01T08:00:00Z",
          "2026-12-01T09:00:00Z",
          4000,
          "Band"
        ),
        steps(
          "b2",
          "2026-12-01T12:00:00Z",
          "2026-12-01T13:00:00Z",
          3000,
          "Band"
        ),
      ],
    })
  );
  await value(
    ingestAs("watch", {
      records: [
        {
          date: "2026-12-01",
          kind: "steps",
          origin: { device: "Watch" },
          type: "daily",
          value: 9000,
        },
      ],
    })
  );
  const { days } = await value(
    call(listDays, { from: "2026-12-01", kinds: ["steps"], to: "2026-12-01" })
  );
  assert.equal(days[0]?.value, 9000);
});

test("a failed check survives empty reads until recovery, without disclosing the refusal", async () => {
  let fails = false;
  const { value, transitions } = setup({
    pulls: {
      withings: ({ cursor }) =>
        fails
          ? Effect.fail(
              new PullRefused({
                reason: "private detail",
                sign_in_url: "https://example.com/connect",
              })
            )
          : Effect.succeed({
              account: "private label",
              cursor: "next",
              more: false,
              records:
                cursor === undefined
                  ? [weight("a", "2026-12-01T12:00:00Z", 72)]
                  : [],
            }),
    },
  });
  await value(call(sync, {}));
  const first = await value(call(listSources, {}));
  const delivered = first.source_status[0]?.last_delivered_at;
  assert.notEqual(delivered ?? null, null);
  fails = true;
  await value(call(sync, {}));
  await value(call(sync, {}));
  const range = { from: "2026-12-01", to: "2026-12-02" };
  const sleep = await value(call(listSleep, range));
  assert.deepEqual(sleep.sessions, []);
  assert.equal(sleep.incomplete, true);
  assert.equal(sleep.source_status[0]?.failed, true);
  assert.match(sleep.source_status[0]?.reason ?? "", /sign in/iu);
  assert.equal(JSON.stringify(sleep).includes("private"), false);
  const trend = await value(call(sleepStats, { date: range.to }));
  assert.deepEqual(trend.source_status, sleep.source_status);
  const failing = await value(call(listSources, {}));
  assert.deepEqual(failing.source_status, sleep.source_status);
  const changes = await value(call(listChanges, {}));
  assert.equal(changes.incomplete, true);
  const workouts = await value(call(listWorkouts, range));
  assert.equal(workouts.incomplete, true);
  await value(
    ingestAs("band", { records: [weight("b", "2026-12-02T12:00:00Z", 73)] })
  );
  const band = await value(call(listSources, { provider: "band" }));
  assert.notEqual(band.source_status[0]?.last_delivered_at ?? null, null);
  assert.equal(band.source_status[0]?.failed, null);
  const id = band.sources[0]?.id;
  assert.ok(id !== undefined);
  const filtered = await value(
    call(listDays, { ...range, kinds: ["weight"], sources: [id] })
  );
  assert.equal(filtered.incomplete, false);
  assert.deepEqual(filtered.source_status, band.source_status);
  fails = false;
  await value(call(sync, {}));
  const recovered = await value(call(coverage, { provider: "withings" }));
  assert.equal(recovered.incomplete, false);
  assert.equal(recovered.source_status[0]?.last_delivered_at, delivered);
  assert.deepEqual(transitions, [true, false]);
  await value(call(forgetSource, { provider: "withings" }));
  const left = await value(call(listSources, {}));
  assert.deepEqual(left.source_status, band.source_status);
});

test("a provider that disappears from discovery still warns on reads", async () => {
  let visible = true;
  const { value } = setup({
    pulls: {
      scale: () =>
        Effect.succeed({
          account: "",
          cursor: "next",
          more: false,
          records: [weight("a", "2026-12-01T12:00:00Z", 72)],
        }),
    },
    visible: () => visible,
  });
  await value(call(sync, {}));
  visible = false;
  await value(call(sync, {}));
  const answer = await value(
    call(listSamples, {
      from: "2026-12-01",
      kind: "weight",
      to: "2026-12-01",
    })
  );
  assert.equal(answer.samples.length, 1);
  assert.equal(answer.incomplete, true);
  assert.equal(answer.source_status[0]?.failed, true);
});

test("an engine that doesn't answer once marks no source as failed", async () => {
  let silent = false;
  const { transitions, value } = setup({
    pulls: {
      scale: () =>
        Effect.succeed({
          account: "",
          cursor: "next",
          more: false,
          records: [weight("a", "2026-12-01T12:00:00Z", 72)],
        }),
    },
    silent: () => silent,
  });
  await value(call(sync, {}));
  const before = await value(call(listSources, {}));
  silent = true;
  const ran = await value(call(sync, {}));
  assert.deepEqual(ran.pulled, []);
  assert.deepEqual(await value(call(listSources, {})), before);
  assert.deepEqual(transitions, []);
});

test("a missing worker is visible even before it has delivered a record", async () => {
  const { value } = setup({ listed: ["gone::health::pull"] });
  await value(call(sync, {}));
  const answer = await value(call(listSources, {}));
  assert.equal(answer.incomplete, true);
  assert.equal(answer.source_status[0]?.source, null);
  assert.equal(answer.source_status[0]?.last_delivered_at, null);
  assert.match(answer.source_status[0]?.reason ?? "", /not running/u);
});

test("the default sample and change pages fit a small answer and explicit limits still win", async () => {
  const { page_size } = Schema.decodeUnknownSync(settings.schema)({});
  const { value } = setup({ settings: { page_size } });
  const records = Array.from({ length: 501 }, (_, index) =>
    weight(String(index), "2026-12-01T12:00:00Z", 70)
  );
  await value(ingestAs("scale", { records }));
  const input = {
    from: "2026-12-01",
    kind: "weight",
    to: "2026-12-01",
  } as const;
  const samples = await value(call(listSamples, input));
  const changes = await value(call(listChanges, {}));
  assert.ok(samples.next !== undefined);
  assert.ok(changes.more);
  for (const page of [samples, changes]) {
    assert.ok(Buffer.byteLength(JSON.stringify(page)) < 100_000);
  }
  const allSamples = await value(call(listSamples, { ...input, limit: 501 }));
  assert.equal(allSamples.samples.length, 501);
  const allChanges = await value(call(listChanges, { limit: 501 }));
  assert.equal(allChanges.changes.length, 501);
});
