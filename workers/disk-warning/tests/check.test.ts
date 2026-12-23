import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { Clock, Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { createLogger } from "evlog";
import { EvlogLogger, call, implement, serve, testLayer } from "iii-effect";
import {
  notify,
  NowhereToTell,
  DeliveryExpired,
  DeliveryPending,
  DeliveryUnknown,
} from "notify/contracts";
import { test } from "vitest";

import { check, job, snapshot, statusLive } from "../src/check.ts";
import { status } from "../src/contracts.ts";
import { folderList, mergeSizes, totals } from "../src/folders.ts";
import { day, empty, GiB, measure, message } from "../src/pressure.ts";
import { settings } from "../src/settings.ts";

const limits = { warnGiB: 100, urgentGiB: 40, days: 7 };

test("net growth uses elapsed days, requires a day, and drops stale points", () => {
  const history = { ...empty, samples: [{ at: 0, free: 200 * GiB }] };
  assert.equal(measure(history, day - 60_000, 140 * GiB, limits).alert, false);
  assert.equal(measure(history, 3 * day, 140 * GiB, limits).daysLeft, 7);
  assert.equal(measure(history, 3 * day, 140 * GiB, limits).alert, true);
  assert.equal(
    measure(history, 3 * day, 140 * GiB, { ...limits, days: 6 }).alert,
    false
  );
  assert.equal(measure(history, 4 * day, 140 * GiB, limits).alert, false);
  assert.equal(measure(history, 2 * day, 210 * GiB, limits).daysLeft, null);
  assert.equal(measure(empty, 0, 100 * GiB, limits).level, "clear");
  assert.equal(measure(empty, 0, 40 * GiB, limits).level, "warning");
  assert.equal(measure(empty, 0, 0, limits).level, "urgent");
});

test("only cron runs the check, retries refusal and rearms after recovery", async () => {
  const alerts: string[] = [];
  const readings = [120, 90, 90, 80, 38, 30, 65, 35, null, null, 30, 110, 80];
  let refused = true;
  const worker = Layer.merge(
    job.layer,
    serve(
      statusLive,
      implement(snapshot, () =>
        Effect.gen(function* sample() {
          const reading = readings.shift();
          const volumes =
            reading === null || reading === undefined
              ? []
              : [{ mount: "/", available: reading * GiB, total: 500 * GiB }];
          return { at: yield* Clock.currentTimeMillis, volumes };
        })
      ),
      implement(notify, (input) => {
        if (refused) {
          refused = false;
          return Effect.fail(new NowhereToTell({ reason: "no own chat" }));
        }
        alerts.push(input.title);
        return Effect.succeed({ chat: "self", message: "ok" });
      })
    )
  ).pipe(
    Layer.provide(settings.of(limits)),
    Layer.provideMerge(testLayer({ name: "disk-warning" }))
  );
  const reports = await Effect.runPromise(
    Effect.gen(function* ticks() {
      assert.equal((yield* call(job.spec, {})).ran, false);
      assert.equal(yield* call(status, {}), null);
      return yield* Effect.forEach(
        [...readings],
        (_, index) =>
          Effect.gen(function* tick() {
            const at = new Date(
              day + 17 * 60_000 + index * 1_800_000
            ).toISOString();
            const input = {
              actual_time: at,
              scheduled_time: at,
              expression: job.conversion.expression,
            };
            const result = yield* call(
              job.spec,
              { input },
              {
                metadata: {
                  __test_observer: "disk-warning::check@cron::on-tick",
                },
              }
            );
            assert.equal(result.ran, true);
            return yield* call(status, {});
          }),
        { concurrency: 1 }
      );
    }).pipe(Effect.provide(worker))
  );
  assert.equal(reports[1]?.deliveryFailed, true);
  assert.equal(reports[2]?.deliveryFailed, false);
  assert.equal(reports[8]?.free, null);
  assert.deepEqual(alerts, [
    "Disk space running low",
    "Disk space critical",
    "Disk space critical",
    "Disk check failed",
    "Disk space running low",
  ]);
});

test("growth compares group sizes and never recommends database deletion", () => {
  const text = message(
    15 * GiB,
    true,
    null,
    [
      { group: "Database", bytes: 40 * GiB },
      { group: "Backups", bytes: 5 * GiB },
    ],
    [
      { group: "Database", bytes: 60 * GiB },
      { group: "Backups", bytes: 8 * GiB },
    ]
  );
  assert.match(text.body, /Database \(\+20\.0 GiB\)/u);
  assert.match(text.body, /old copies in Backups/u);
  assert.equal(text.urgency, "urgent");
});

test("prefix measures only matching real folders and returns no filesystem names", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "disk-test-"));
  try {
    const dir = path.join(root, "copy-private");
    await mkdir(dir);
    await writeFile(path.join(dir, "private"), Buffer.alloc(8192, 1));
    await symlink(dir, path.join(root, "copy-link"));
    const result = await Effect.runPromise(
      totals([
        { group: "Backups", path: path.join(root, "copy-*") },
        { group: "Database", path: "/" },
      ])
    );
    assert.equal(result.length, 1);
    assert.equal(result[0]?.group, "Backups");
    assert.ok((result[0]?.bytes ?? 0) > 0);
    assert.doesNotMatch(JSON.stringify(result), /private/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a cleanup keeps the earlier samples and one short build does not dominate a day", () => {
  const history = { ...empty, samples: [{ at: 0, free: 120 * GiB }] };
  const reset = measure(history, day, 400 * GiB, limits);
  assert.equal(reset.samples.length, 2);
  const next = measure(
    { ...empty, samples: reset.samples },
    2 * day,
    300 * GiB,
    limits
  );
  assert.equal(next.daysLeft, 3);
  const flat = Array.from({ length: 24 }, (_, hour) => ({
    at: hour * 3_600_000,
    free: 300 * GiB,
  }));
  assert.equal(
    measure({ ...empty, samples: flat }, day, 250 * GiB, limits).alert,
    false
  );
  assert.equal(
    measure({ ...empty, sent: "warning" }, day, 101 * GiB, limits).armed,
    "warning"
  );
  assert.equal(
    measure({ ...empty, sent: "urgent" }, day, 41 * GiB, limits).armed,
    "urgent"
  );
  assert.equal(
    measure({ ...empty, sent: "urgent" }, day, 50 * GiB, limits).armed,
    "warning"
  );
});

test("folder configuration rejects unknown groups and incomplete totals keep the old size", () => {
  assert.equal(folderList("bad"), null);
  assert.equal(folderList('[{"group":"private","path":"/data"}]'), null);
  const sizes = mergeSizes(
    [
      { group: "Builds", bytes: 100 },
      { group: "Caches", bytes: 20 },
    ],
    [{ group: "Caches", bytes: 30 }]
  );
  assert.deepEqual(sizes, [
    { group: "Builds", bytes: 100 },
    { group: "Caches", bytes: 30 },
  ]);
});

test("a single build in the middle of the window stays quiet, daily cleanups count toward net growth", () => {
  for (const hours of [24, 72]) {
    const drop = hours === 24 ? 45 : 90;
    const samples = Array.from({ length: hours }, (_, hour) => ({
      at: (hour * day) / 24,
      free: (374 - (hour >= hours / 2 ? drop : 0)) * GiB,
    }));
    assert.equal(
      measure(
        { ...empty, samples },
        (hours * day) / 24,
        (374 - drop) * GiB,
        limits
      ).alert,
      false
    );
  }
  const cycles = Array.from({ length: 72 }, (_, hour) => ({
    at: (hour * day) / 24,
    free: (500 - (hour * 150) / 24 + Math.floor(hour / 24) * 100) * GiB,
  }));
  const result = measure(
    { ...empty, samples: cycles },
    3 * day,
    350 * GiB,
    limits
  );
  assert.equal(result.daysLeft, 7);
  assert.equal(result.alert, true);
});

test("a missing group is named even when it has never been readable", () => {
  const note = message(10 * GiB, true, null, [], [], ["Builds"], true);
  assert.match(note.body, /Could not measure Builds/u);
  assert.match(note.body, /earlier delivery attempt/u);
});

test("recurring temporary builds and backup rotation keep the underlying growth rate", () => {
  const points = Array.from({ length: 144 }, (_, tick) => ({
    at: (tick * day) / 48,
    free:
      (580 - (tick * 60) / 48 - ([12, 13].includes(tick % 48) ? 170 : 0)) * GiB,
  }));
  const steady = measure(
    { ...empty, samples: points },
    3 * day,
    400 * GiB,
    limits
  );
  assert.equal(steady.daysLeft, 400 / 60);
  assert.equal(steady.alert, true);
  const backups = points.map(({ at }, tick) => ({
    at,
    free:
      (180 -
        20 * Math.floor(tick / 48) -
        (tick % 48 >= 12 ? 20 : 0) -
        ([12, 13].includes(tick % 48) ? 40 : 0)) *
      GiB,
  }));
  assert.equal(
    measure({ ...empty, samples: backups }, 3 * day, 120 * GiB, limits)
      .daysLeft,
    6
  );
  const build = points.slice(0, 48).map(({ at }, tick) => ({
    at,
    free: (374 - 25 * Number(tick >= 20) - 25 * Number(tick >= 21)) * GiB,
  }));
  assert.equal(
    measure({ ...empty, samples: build }, day, 324 * GiB, limits).alert,
    false
  );
});

test("a missing one-day comparison cannot rearm a forecast", () => {
  const previous = {
    ...empty,
    sent: "warning" as const,
    forecastActive: true,
    samples: [{ at: 0, free: 400 * GiB }],
  };
  assert.equal(measure(previous, 2 * day, 340 * GiB, limits).armed, "warning");
  assert.equal(measure(previous, day, 395 * GiB, limits).armed, "clear");
  assert.equal(measure(previous, day, null, limits).forecastActive, true);
});

test("folder growth reports the actual baseline time", () => {
  const note = message(
    20 * GiB,
    true,
    null,
    [{ group: "Builds", bytes: GiB, measuredAt: day }],
    [{ group: "Builds", bytes: 2 * GiB }]
  );
  assert.match(note.body, /since 1970-01-02 00:00 UTC/u);
});

test("only definite expiry gives an ongoing warning a new ID", async () => {
  const ids: (string | undefined)[] = [];
  const errors = [
    new DeliveryPending({}),
    new DeliveryUnknown({}),
    new DeliveryExpired({}),
  ];
  const worker = serve(
    implement(snapshot, () =>
      Clock.currentTimeMillis.pipe(
        Effect.map((at) => ({
          at,
          volumes: [{ mount: "/", available: 80 * GiB, total: 500 * GiB }],
        }))
      )
    ),
    implement(notify, ({ deliveryId }) => {
      ids.push(deliveryId);
      const failure = errors.shift();
      return failure
        ? Effect.fail(failure)
        : Effect.succeed({ chat: "device", message: "ok" });
    })
  ).pipe(
    Layer.provideMerge(settings.of(limits)),
    Layer.provideMerge(testLayer({ name: "disk-warning" }))
  );
  await Effect.runPromise(
    Effect.gen(function* run() {
      for (let tick = 0; tick < 5; tick += 1) {
        yield* TestClock.adjust("30 minutes");
        yield* check;
      }
    }).pipe(
      Effect.provideService(EvlogLogger, createLogger()),
      Effect.provide(worker.pipe(Layer.provideMerge(TestClock.layer())))
    )
  );
  assert.equal(ids.length, 4);
  assert.notEqual(ids[0], undefined);
  assert.notEqual(ids[3], undefined);
  assert.deepEqual(ids.slice(0, 3), [ids[0], ids[0], ids[0]]);
  assert.notEqual(ids[0], ids[3]);
});
