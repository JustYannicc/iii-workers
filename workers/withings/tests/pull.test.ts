// withings::health::pull on a stand-in for connect: what it asks Withings, the records it makes
// of the answers, and where the next pull goes on from.
import assert from "node:assert/strict";

import { SignInRequired } from "connect/contracts";
import { Predicate } from "effect";
import type { HealthRecord, PullOutput } from "health/contracts";
import { PullRefused } from "health/contracts";
import { call } from "iii-effect";
import { test } from "vitest";

import { pull } from "../src/contracts.ts";
import { readCursor, writeCursor } from "../src/cursor.ts";
import { sleepOf } from "../src/mapping.ts";
import {
  actionOf,
  fake,
  freeNight,
  measures,
  night,
  NIGHT_START,
  NOW,
  ok,
  refusal,
  summaries,
  weighIn,
  withings,
} from "./fixtures.ts";

const pulled = async (
  stand: ReturnType<typeof withings>,
  cursor?: string
): Promise<PullOutput> => {
  const result = await stand.run(
    call(pull, cursor === undefined ? {} : { cursor })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success;
};

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

const keysOf = (out: PullOutput) =>
  out.records.flatMap((record) =>
    record.type === "sample" ? [record.key] : []
  );

const find = (records: readonly HealthRecord[], key: string) =>
  records.find((record) => "key" in record && record.key === key);

test("a first pull reads all history and hands each endpoint in as the layer's records, in its units", async () => {
  const stand = withings(fake(), { settings: { recentDays: 0 } });
  const out = await pulled(stand);

  const meas = stand.sent.find((sent) => actionOf(sent) === "/measure getmeas");
  assert.deepEqual(meas?.query, {
    action: "getmeas",
    category: "1",
    lastupdate: "0",
    meastypes: "1,4,5,6,8,9,10,11,12,54,71,73,76,77,88,123",
  });
  assert.equal(
    stand.sent.find((sent) => actionOf(sent) === "/v2/sleep getsummary")?.query
      ?.lastupdate,
    "0"
  );

  // value × 10^unit: 65750 × 10^-3 kg.
  assert.deepEqual(find(out.records, "meas/101/1"), {
    key: "meas/101/1",
    kind: "weight",
    origin: { device: "Body+" },
    start: "2025-12-10T20:53:20Z",
    time_zone: "Europe/Berlin",
    type: "sample",
    value: 65.75,
  });
  const fat = find(out.records, "meas/101/6");
  assert.ok(fat?.type === "sample" && fat.value === 22.15);
  const temperature = find(out.records, "meas/101/71");
  assert.ok(
    temperature?.type === "sample" && temperature.kind === "body_temperature"
  );
  // Vascular age has no kind in the layer; someone else's weigh-in is left out.
  assert.equal(find(out.records, "meas/101/155"), undefined);
  assert.equal(find(out.records, "meas/102/1"), undefined);
  // Withings is metric: no record names a unit of its own.
  assert.ok(out.records.every((record) => !("unit" in record)));

  const steps = out.records.filter(
    (record) => record.type === "daily" && record.kind === "steps"
  );
  // Google Fit's day, imported by Withings, keeps its own origin, so the layer never adds them up.
  assert.deepEqual(
    steps.map((record) => [
      record.type === "daily" && record.origin?.device,
      record.type === "daily" && record.value,
    ]),
    [
      ["ScanWatch 2", 8000],
      ["GoogleFit tracker", 1209],
    ]
  );
  const scanwatch = out.records.filter(
    (record) =>
      record.type === "daily" && record.origin?.device === "ScanWatch 2"
  );
  assert.deepEqual(
    Object.fromEntries(
      scanwatch.map((record) => [
        record.type === "daily" ? record.kind : "",
        record.type === "daily" ? record.value : 0,
      ])
    ),
    {
      active_energy: 300.5,
      active_minutes: 30,
      distance: 6000.5,
      floors: 5,
      steps: 8000,
      total_energy: 2300.25,
    }
  );

  assert.deepEqual(find(out.records, "workout/555"), {
    activity: "running",
    details: {
      calories: 400,
      category: 2,
      distance: 5000,
      hr_average: 150,
      hr_max: 175,
      intensity: 50,
      steps: 6000,
    },
    distance: 5000,
    end: "2025-12-09T17:06:40Z",
    energy: 400,
    heart_rate_average: 150,
    heart_rate_max: 175,
    key: "workout/555",
    origin: { device: "ScanWatch 2" },
    start: "2025-12-09T16:16:40Z",
    steps: 6000,
    time_zone: "America/New_York",
    type: "workout",
  });
  // A category Withings added since is other, with its code kept.
  const unknown = find(out.records, "workout/556");
  assert.ok(unknown?.type === "workout");
  assert.equal(unknown.activity, "other");
  assert.deepEqual(unknown.details, { category: 999 });

  const sleep = find(out.records, `sleep/${night.id}`);
  assert.ok(sleep?.type === "sleep");
  assert.equal(sleep.score, 37);
  assert.equal(sleep.origin?.device, "Sleep Analyzer");
  assert.equal(sleep.time_zone, "Europe/Berlin");
  assert.deepEqual(sleep.stage_seconds, {
    awake: 3060,
    deep: 5820,
    light: 10_440,
    rem: 2400,
  });
  assert.equal(sleep.details?.snoring, 1080);
  assert.equal(sleep.details?.apnea_hypopnea_index, 9);
  // Sleep Get's list of segments, in order, as the layer's stages.
  assert.deepEqual(
    sleep.stages.map((span) => span.stage),
    ["awake", "light", "deep", "rem", "out_of_bed"]
  );
  assert.equal(sleep.stages[0]?.start, "2021-04-17T20:30:53Z");

  // A free plan's night: the paid fields are simply absent.
  const free = find(out.records, `sleep/${freeNight.id}`);
  assert.ok(free?.type === "sleep");
  assert.equal("score" in free, false);
  assert.equal(free.details?.hr_average, undefined);
  assert.deepEqual(free.stage_seconds, {
    awake: 1200,
    deep: 6000,
    light: 12_000,
    rem: 3000,
  });

  assert.equal(out.more, false);
  assert.equal(out.complete, undefined);
});

test("paging and watermarks live in the cursor: the next pull goes on where this one stopped", async () => {
  const pages = fake({
    "/measure getmeas": (sent) => {
      if (sent.query?.lastupdate !== "0") {
        return ok({ ...measures(), measuregrps: [] });
      }
      return sent.query.offset === undefined
        ? ok(measures(1, 7))
        : ok({ ...measures(0, 0), measuregrps: [] });
    },
  });
  const small = { settings: { recentDays: 0, requestsPerPull: 4 } };
  // Four requests leave two for the sweeps: measures and activity, then it stops.
  const stand = withings(pages, small);
  const first = await pulled(stand);
  assert.equal(first.more, true);
  assert.deepEqual(
    stand.sent.map((sent) => actionOf(sent)),
    ["/measure getmeas", "/v2/measure getactivity"]
  );
  const place = readCursor(first.cursor).cursor.accounts.work;
  assert.equal(place?.sweeps.meas.offset, 7);
  assert.ok(Predicate.isNumber(place?.sweeps.activity.since));

  // The next pull starts where the budget stopped, so every sweep gets its turn.
  const second = withings(pages, small);
  const next = await pulled(second, first.cursor);
  assert.deepEqual(
    second.sent
      .slice(0, 2)
      .map((sent) => [actionOf(sent), sent.query?.lastupdate]),
    [
      ["/v2/measure getworkouts", "0"],
      ["/v2/sleep getsummary", "0"],
    ]
  );
  const third = withings(pages, small);
  const after = await pulled(third, next.cursor);
  assert.deepEqual(
    [third.sent[0]?.path, third.sent[0]?.query?.offset],
    ["/measure", "7"]
  );
  // The new watermark is Withings' clock when the sweep began, ten minutes back.
  const caught = readCursor(after.cursor).cursor.accounts.work;
  assert.equal(caught?.sweeps.meas.since, 1_765_500_000 - 600);

  // Once every sweep has caught up and every night has its stages, there is no more.
  const drain = async (out: PullOutput, rounds: number): Promise<PullOutput> =>
    out.more && rounds > 0
      ? await drain(
          await pulled(withings(pages, small), out.cursor),
          rounds - 1
        )
      : out;
  const drained = await drain(after, 10);
  assert.equal(drained.more, false);
  const cursorNow = drained.cursor;
  const last = withings(pages, { settings: { recentDays: 0 } });
  await pulled(last, cursorNow);
  assert.equal(
    last.sent.find((sent) => actionOf(sent) === "/measure getmeas")?.query
      ?.lastupdate,
    String(1_765_500_000 - 600)
  );
});

test("a night longer than 24 hours is read from Sleep Get in two pieces and handed in whole", async () => {
  const long = { ...night, enddate: NIGHT_START + 108_000 };
  const stand = withings(
    fake({
      "/v2/sleep getsummary": (sent) =>
        sent.query?.lastupdate === "0" ? ok(summaries([long])) : undefined,
    }),
    { settings: { recentDays: 0 } }
  );
  const out = await pulled(stand);
  assert.deepEqual(
    stand.sent
      .filter((sent) => actionOf(sent) === "/v2/sleep get")
      .map((sent) => [
        Number(sent.query?.startdate),
        Number(sent.query?.enddate),
      ]),
    [
      [NIGHT_START, NIGHT_START + 86_400],
      [NIGHT_START + 86_400, NIGHT_START + 108_000],
    ]
  );
  const sleep = find(out.records, `sleep/${night.id}`);
  assert.ok(sleep?.type === "sleep");
  assert.equal(sleep.stages.length, 10);
});

test("nights beyond nightsPerPull wait in the cursor, and a later pull hands them in with their stages", async () => {
  const stand = withings(fake(), {
    settings: { nightsPerPull: 1, recentDays: 0 },
  });
  const first = await pulled(stand);
  const sleeps = first.records.filter((record) => record.type === "sleep");
  // The newest night first; the other waits, and is not handed in without its stages.
  assert.deepEqual(
    sleeps.map((record) => record.type === "sleep" && record.key),
    [`sleep/${freeNight.id}`]
  );
  assert.equal(first.more, true);
  assert.deepEqual(readCursor(first.cursor).cursor.accounts.work?.nights, [
    [night.id, night.date],
  ]);

  const later = withings(fake(), {
    settings: { nightsPerPull: 1, recentDays: 0 },
  });
  const second = await pulled(later, first.cursor);
  const summary = later.sent.find(
    (sent) =>
      actionOf(sent) === "/v2/sleep getsummary" &&
      sent.query?.startdateymd !== undefined
  );
  assert.equal(summary?.query?.startdateymd, night.date);
  assert.equal(summary?.query?.enddateymd, night.date);
  const handed = find(second.records, `sleep/${night.id}`);
  assert.ok(handed?.type === "sleep" && handed.stages.length === 5);
  assert.equal(second.more, false);
});

test("once caught up, recent days are read again whole and declared complete, so deletions show", async () => {
  const stand = withings(fake(), { settings: { recentDays: 3 } });
  const out = await pulled(stand);
  const from = day(NOW - 2 * 86_400_000);
  const to = day(NOW + 14 * 3_600_000);
  assert.deepEqual(
    out.complete?.map((window) => [window.of, window.from, window.to]),
    [
      ["sample", from, to],
      ["daily", from, to],
      ["workout", from, to],
      ["sleep", from, to],
    ]
  );
  // Days are asked for from one day earlier than declared, in case Withings dates a record a
  // day before the layer does.
  const recent = stand.sent.find(
    (sent) =>
      actionOf(sent) === "/v2/measure getactivity" &&
      sent.query?.startdateymd !== undefined
  );
  assert.equal(recent?.query?.startdateymd, day(NOW - 3 * 86_400_000));
});

test("while history is still being swept, no day is declared complete", async () => {
  const out = await pulled(
    withings(
      fake({
        "/measure getmeas": (sent) =>
          sent.query?.lastupdate === "0" ? ok(measures(1, 7)) : undefined,
      }),
      { settings: { recentDays: 3, requestsPerPull: 4 } }
    )
  );
  assert.equal(out.complete, undefined);
  assert.equal(out.more, true);
});

test("a token Withings refuses means a person signs in again, with connect's link", async () => {
  const stand = withings(
    refusal(
      401,
      "XRequestID: Not provided invalid_token: The access token provided is invalid"
    )
  );
  const result = await stand.run(call(pull, {}));
  assert.ok(result._tag === "Failure" && result.failure instanceof PullRefused);
  assert.match(result.failure.reason, /sign in to Withings again/u);
  assert.equal(
    result.failure.sign_in_url,
    "http://127.0.0.1:3111/connect/start?service=withings"
  );
});

test("a sign-in connect could not renew reaches the layer with its link", async () => {
  const stand = withings(
    new SignInRequired({
      account: "work",
      reason: "Withings refused a sign-in that had just been renewed.",
      service: "withings",
      sign_in_url:
        "http://127.0.0.1:3111/connect/start?service=withings&account=work",
    })
  );
  const result = await stand.run(call(pull, {}));
  assert.ok(result._tag === "Failure" && result.failure instanceof PullRefused);
  assert.equal(
    result.failure.sign_in_url,
    "http://127.0.0.1:3111/connect/start?service=withings&account=work"
  );
});

test("Withings' rate limit (601) fails the pull saying so, with no sign-in", async () => {
  const stand = withings(refusal(601, "Too many requests"));
  const result = await stand.run(call(pull, {}));
  assert.ok(result._tag === "Failure" && result.failure instanceof PullRefused);
  assert.match(result.failure.reason, /rate limiting/u);
  assert.equal(result.failure.sign_in_url, undefined);
});

test("a cursor this worker cannot read starts from the beginning", async () => {
  const stand = withings(fake(), { settings: { recentDays: 0 } });
  await pulled(stand, "not json");
  assert.equal(stand.sent[0]?.query?.lastupdate, "0");
});

test("however many nights wait for their stages, the cursor drops none", async () => {
  const caught = { since: 1_765_000_000 };
  const waiting = Array.from(
    { length: 3100 },
    (_, index) =>
      [
        1_000_000 + index,
        day(Date.UTC(2017, 0, 1) + index * 86_400_000),
      ] as const
  );
  const cursor = writeCursor({
    accounts: {
      work: {
        nights: waiting,
        sweeps: {
          activity: caught,
          meas: caught,
          sleep: caught,
          workouts: caught,
        },
      },
    },
    round: [],
    v: 1,
  });
  const out = await pulled(
    withings(fake(), { settings: { nightsPerPull: 1, recentDays: 0 } }),
    cursor
  );
  const kept = readCursor(out.cursor).cursor.accounts.work?.nights ?? [];
  // The newest night's day was read whole and it was not there: gone in Withings. Every other
  // night still waits, the oldest included.
  assert.equal(kept.length, 3099);
  assert.deepEqual(kept.at(-1), waiting[0]);
  assert.equal(out.more, true);
});

test("a night Withings got from another app, with only time asleep, counts as asleep", () => {
  const imported = {
    ...night,
    data: {
      asleepduration: 25_200,
      total_timeinbed: 27_000,
      wakeupduration: 1800,
    },
  };
  assert.deepEqual(sleepOf(imported, []).stage_seconds, {
    asleep: 25_200,
    awake: 1800,
  });
  // Staged nights keep their stages; asleepduration is not added on top.
  assert.equal(
    sleepOf({ ...night, data: { ...night.data, asleepduration: 18_660 } }, [])
      .stage_seconds?.asleep,
    undefined
  );
});

test("a page larger than one answer is handed in over two pulls, none twice, each answer within the layer's limit", async () => {
  // 1800 weigh-ins of three layer kinds each: 5400 records on one Getmeas page.
  const big = {
    ...measures(),
    measuregrps: Array.from({ length: 1800 }, (_, index) => ({
      ...weighIn,
      grpid: 10_000 + index,
      measures: weighIn.measures.slice(0, 3),
    })),
  };
  const pages = fake({
    "/measure getmeas": (sent) =>
      sent.query?.lastupdate === "0" ? ok(big) : undefined,
  });
  const first = await pulled(withings(pages, { settings: { recentDays: 0 } }));
  assert.ok(first.records.length <= 5000);
  assert.equal(first.more, true);
  const half = readCursor(first.cursor).cursor.accounts.work?.sweeps.meas;
  // The watermark and offset stay on the page until all of it is handed in.
  assert.deepEqual(half, { since: 0, skip: 4900, started: 1_765_500_000 });

  const again = withings(pages, { settings: { recentDays: 0 } });
  const second = await pulled(again, first.cursor);
  assert.ok(second.records.length <= 5000);
  const meas = again.sent.find((sent) => actionOf(sent) === "/measure getmeas");
  assert.deepEqual(
    [meas?.query?.lastupdate, meas?.query?.offset],
    ["0", undefined]
  );

  const handed = [...keysOf(first), ...keysOf(second)];
  assert.equal(handed.length, 5400);
  assert.equal(new Set(handed).size, 5400);
  assert.deepEqual(
    readCursor(second.cursor).cursor.accounts.work?.sweeps.meas,
    {
      since: 1_765_500_000 - 600,
    }
  );
  // The rest of the pull went on as usual: both nights with their stages.
  assert.equal(
    second.records.filter((record) => record.type === "sleep").length,
    2
  );
});
