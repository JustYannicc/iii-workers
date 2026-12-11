// The layer on a test worker, with iii's database worker played by node:sqlite: records handed in
// and read back in canonical units, days chosen by priority, sleep, changes and deletions. No
// engine.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer } from "effect";
import type { SqlClient } from "effect/sql";
import type { WideEvent } from "evlog";
import { call, implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { layer as sqlClient } from "iii-effect-adapters/sql-client";
import { databaseInMemory } from "iii-effect-adapters/testing/database";

import {
  changed,
  coverage,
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
import type { Changed, HealthRecord, PullOutput } from "../src/contracts.ts";
import { forgetSourceLive, ingestLive, reads } from "../src/functions.ts";
import { DEFAULT_PRIORITY, settings } from "../src/settings.ts";
import type { Settings } from "../src/settings.ts";
import { listSleepLive, sleepStatsLive } from "../src/sleep.ts";
import { migrate } from "../src/store.ts";
import { syncLive } from "../src/sync.ts";

const defaults: Settings = {
  page_size: 1000,
  pages_per_sync: 5,
  priority: DEFAULT_PRIORITY,
  providers: [{ provider: "withings" }, { provider: "google-health" }],
  sleep_need_minutes: 480,
  sleep_repay_cap_minutes: 60,
  sleep_repay_ratio: 0.7,
  sync_every_minutes: 60,
  time_zone: "Europe/Zurich",
};

interface Setup {
  readonly pulls?: Record<
    string,
    (input: { cursor?: string }) => Effect.Effect<PullOutput, PullRefused>
  >;
  readonly settings?: Partial<Settings>;
}

const setup = (options: Setup = {}) => {
  const events: WideEvent[] = [];
  const announced: Changed[] = [];
  const database = databaseInMemory();
  const pulls = Object.entries(options.pulls ?? {}).map(([provider, answer]) =>
    implement(pullContract(provider), (input) => answer(input))
  );
  const functions = serve(
    ...reads,
    listSleepLive,
    sleepStatsLive,
    ingestLive,
    forgetSourceLive,
    syncLive,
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
    Layer.provide(settings.of({ ...defaults, ...options.settings })),
    Layer.provideMerge(
      testLayer({
        name: "health",
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const run = async <A, E>(
    effect: Effect.Effect<A, E, IIIWorker | SqlClient.SqlClient>
  ) =>
    await Effect.runPromise(
      Effect.result(Effect.andThen(Effect.orDie(migrate), effect)).pipe(
        Effect.provide(live)
      )
    );
  const value = async <A, E>(
    effect: Effect.Effect<A, E, IIIWorker | SqlClient.SqlClient>
  ) => {
    const result = await run(effect);
    if (result._tag === "Failure") {
      assert.fail(`expected success, got ${JSON.stringify(result.failure)}`);
    }
    return result.success;
  };
  return { announced, database, events, run, value };
};

const weight = (
  key: string,
  start: string,
  value: number,
  unit?: string
): HealthRecord => ({
  key,
  kind: "weight",
  origin: { device: "Body+" },
  start,
  type: "sample",
  value,
  ...(unit === undefined ? {} : { unit }),
});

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

await test("samples come back in the kind's own unit, on the day the person lived them", async () => {
  const { value } = setup();
  const kept = await value(
    call(ingest, {
      provider: "withings",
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
    // 23:30 UTC is half past midnight the next day in Zurich.
    [
      ["2026-12-01", 70, 60],
      ["2026-12-03", 70, 60],
    ]
  );
});

await test("handing the same records in again changes nothing; a different value is one change", async () => {
  const { value } = setup();
  const records = [weight("w1", "2026-12-01T06:30:00Z", 70)];
  await value(call(ingest, { provider: "withings", records }));
  const again = await value(call(ingest, { provider: "withings", records }));
  assert.equal(again.changed, 0);
  const moved = await value(
    call(ingest, {
      provider: "withings",
      records: [weight("w1", "2026-12-01T06:30:00Z", 71)],
    })
  );
  assert.equal(moved.changed, 1);
});

await test("a record in a unit its kind does not take is refused by its place, the rest kept", async () => {
  const { value } = setup();
  const kept = await value(
    call(ingest, {
      provider: "withings",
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

await test("a day's steps come from the provider first in priority, never two added together", async () => {
  const { value } = setup();
  await value(
    call(ingest, {
      provider: "google-health",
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
    call(ingest, {
      provider: "withings",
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

await test("body measures take the day's last reading; the priority setting can be changed", async () => {
  const { value } = setup({
    settings: { priority: { default: ["google-health", "withings"] } },
  });
  await value(
    call(ingest, {
      provider: "withings",
      records: [
        weight("w1", "2026-12-01T06:00:00Z", 70),
        weight("w2", "2026-12-01T18:00:00Z", 71),
      ],
    })
  );
  await value(
    call(ingest, {
      provider: "google-health",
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

await test("sleep: stage seconds from spans, the night's date, and the mat chosen over the band", async () => {
  const { value } = setup();
  await value(
    call(ingest, {
      provider: "withings",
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
          time_zone: "Europe/Zurich",
          type: "sleep",
        },
      ],
    })
  );
  await value(
    call(ingest, {
      provider: "google-health",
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

await test("changes since a cursor name each record's day and kind, deletions included, oldest first", async () => {
  const { value } = setup();
  const first = await value(
    call(ingest, {
      provider: "withings",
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
    call(ingest, {
      provider: "withings",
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

await test("days handed in whole delete what the source no longer has for them, and nothing else", async () => {
  const { value } = setup();
  await value(
    call(ingest, {
      provider: "google-health",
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
    call(ingest, {
      complete: [
        { from: "2026-12-01", kind: "steps", of: "sample", to: "2026-12-02" },
      ],
      provider: "google-health",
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

await test("a change is announced on health::on-changed with kinds and days, never a value", async () => {
  const { announced, events, value } = setup();
  await value(
    call(ingest, {
      provider: "withings",
      records: [weight("w1", "2026-12-01T06:30:00Z", 70.4)],
    })
  );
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

await test("sync pulls each source from its kept cursor until it has no more, and says why one failed", async () => {
  const cursors: (string | undefined)[] = [];
  const { value } = setup({
    pulls: {
      "google-health": () =>
        Effect.fail(
          new PullRefused({
            reason: "Google needs a sign-in",
            sign_in_url: "https://example.com/connect",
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
      ["withings", "done", 2, 2],
      ["google-health", "failed", 0, 0],
    ]
  );
  assert.equal(first.pulled[1]?.sign_in_url, "https://example.com/connect");
  await value(call(sync, { providers: ["withings"] }));
  assert.deepEqual(cursors, [undefined, "1", "2"]);
  const { sources } = await value(call(listSources, { provider: "withings" }));
  assert.equal(sources[0]?.account, "personal");
});

await test("a source that is not running is a failed pull with that reason, not a failed sync", async () => {
  const { value } = setup();
  const result = await value(call(sync, {}));
  assert.deepEqual(
    result.pulled.map((one) => one.status),
    ["failed", "failed"]
  );
  assert.match(
    result.pulled[0]?.reason ?? "",
    /not running|not found|function/iu
  );
});

await test("coverage says which source has what for which days; forgetting a source deletes it all", async () => {
  const { announced, value } = setup();
  await value(
    call(ingest, {
      provider: "apple-health",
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

/** A night of light sleep at the mat, in Zurich, ending on a December day. */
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
  time_zone: "Europe/Zurich",
  type: "sleep" as const,
});

await test("sleep stats: debt against the need, bed and wake across midnight, regularity, per window", async () => {
  const { value } = setup();
  await value(
    call(ingest, {
      provider: "withings",
      records: [
        // Bed at 23:30 and 00:30 Zurich time; 7 and 7.5 hours asleep against a need of 8.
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
    call(ingest, {
      provider: "withings",
      records: [night(12, "21:00", "06:30", 9.5)],
    })
  );
  const later = await value(
    call(sleepStats, { date: "2026-12-12", windows: [14] })
  );
  assert.equal(later.windows[0]?.debt_minutes, 30);
});

await test("two devices' days of one provider stay apart, and the day's value is one of them", async () => {
  const { value } = setup();
  await value(
    call(ingest, {
      provider: "withings",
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

await test("within a batch the last record for a key wins, a deletion included", async () => {
  const { value } = setup();
  await value(
    call(ingest, {
      provider: "withings",
      records: [weight("w1", "2026-12-01T06:30:00Z", 70)],
    })
  );
  await value(
    call(ingest, {
      provider: "withings",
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

await test("a window deletes only its own provider's records of its kind; a refused record keeps its copy", async () => {
  const { value } = setup();
  await value(
    call(ingest, {
      provider: "google-health",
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
    call(ingest, {
      provider: "withings",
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
    call(ingest, {
      complete: [
        { from: "2026-12-01", kind: "steps", of: "sample", to: "2026-12-01" },
      ],
      provider: "google-health",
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

await test("bed and wake come from the moments of the spans, whatever their offsets", async () => {
  const { value } = setup();
  await value(
    call(ingest, {
      provider: "health-connect",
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
          time_zone: "Europe/Zurich",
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
