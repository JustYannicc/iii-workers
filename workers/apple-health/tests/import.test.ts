import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { zipSync, strToU8 } from "fflate";
import { ingest, RecordsRefused, toCanonical } from "health/contracts";
import type {
  HealthRecord,
  SampleRecord,
  SleepRecord,
  WorkoutRecord,
} from "health/contracts";
import {
  CallFailed,
  call,
  implement,
  memoryState,
  serve,
  testLayer,
  waitFor,
} from "iii-effect";
import type { IIIWorker, MemoryState } from "iii-effect";
import { stateGet, stateSet } from "iii-effect/state";

import manifest from "../package.json" with { type: "json" };
import {
  getImport,
  importExport,
  ImportRefused,
  ImportRunning,
  listImports,
  NoSuchImport,
} from "../src/contracts.ts";
import type { Progress } from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { importSession, importsLayer } from "../src/imports.ts";
import { settings } from "../src/settings.ts";
import { presignUrl } from "../src/source.ts";
import { exportXml, PHONE_NAME, TOP_LEVEL, WATCH_NAME } from "./fixture.ts";

// The export as a zip, as the Health app writes it, with a route and a clinical document beside it.
const zipped = zipSync({
  "apple_health_export/electrocardiograms/ecg_2024-03-10.csv":
    strToU8("Name,Robin\n"),
  "apple_health_export/export.xml": strToU8(exportXml),
  "apple_health_export/export_cda.xml": strToU8(
    '<?xml version="1.0"?><ClinicalDocument><HealthData/></ClinicalDocument>'
  ),
  "apple_health_export/workout-routes/route_2024-03-10.gpx": strToU8("<gpx/>"),
});

const server = createServer((request, response) => {
  if (request.url === "/exports/export.zip") {
    response.writeHead(200, { "content-length": zipped.byteLength });
    response.end(zipped);
    return;
  }
  response.writeHead(404).end();
});
const folder = await mkdtemp(path.join(tmpdir(), "apple-health-"));
await writeFile(path.join(folder, "export.zip"), zipped);
await writeFile(path.join(folder, "export.xml"), exportXml);
await writeFile(path.join(folder, "notes.txt"), "not an export");
// Exports cut short, as an upload or a copy that stopped would leave them: the XML at half its
// length, and a zip of the XML alone cut inside it.
const xmlBytes = strToU8(exportXml);
const zippedXml = zipSync({ "apple_health_export/export.xml": xmlBytes });
await writeFile(
  path.join(folder, "cut.xml"),
  xmlBytes.slice(0, Math.floor(xmlBytes.byteLength / 2))
);
await writeFile(
  path.join(folder, "cut.zip"),
  zippedXml.slice(0, Math.floor(zippedXml.byteLength * 0.6))
);
// The export whole, then a route stored after it and cut in half.
const route = strToU8(`<gpx>${"<trkpt/>".repeat(20_000)}</gpx>`);
const withRoute = zipSync({
  "apple_health_export/export.xml": xmlBytes,
  "apple_health_export/workout-routes/route_2024-03-10.gpx": [
    route,
    { level: 0 },
  ],
});
await writeFile(
  path.join(folder, "cut-route.zip"),
  withRoute.slice(0, withRoute.byteLength - Math.floor(route.byteLength / 2))
);
server.listen(0, "127.0.0.1");
await once(server, "listening");
// The process ends when the tests do.
server.unref();
const address = server.address();
if (address === null || typeof address === "string") {
  throw new Error("the stand-in storage is not listening");
}
const base = `http://127.0.0.1:${address.port}`;

interface Setup {
  /** What health::ingest answers for each batch, after the stand-in kept it. */
  readonly answer?: (
    batch: readonly HealthRecord[],
    index: number
  ) => "refuse" | "ok";
  readonly settings?: Partial<typeof settings.schema.Type>;
  readonly state?: MemoryState;
  readonly intercept?: Parameters<typeof testLayer>[0] extends infer O
    ? O extends { intercept?: infer I }
      ? I
      : never
    : never;
}

/** The worker on a test layer, with stand-ins for health::ingest and storage::presignUrl. */
const run = async <A, E>(
  effect: (context: {
    kept: HealthRecord[][];
  }) => Effect.Effect<A, E, IIIWorker>,
  setup: Setup = {}
) => {
  const events: WideEvent[] = [];
  const kept: HealthRecord[][] = [];
  const seenKeys = new Set<string>();
  const ingestStandIn = implement(ingest, ({ records }) => {
    const index = kept.length;
    kept.push([...records]);
    if (setup.answer?.(records, index) === "refuse") {
      return Effect.fail(
        new RecordsRefused({ reason: "The store refused this batch." })
      );
    }
    let changed = 0;
    for (const record of records) {
      const key =
        "key" in record ? record.key : `${record.kind}/${record.date}`;
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        changed += 1;
      }
    }
    return Effect.succeed({
      changed,
      cursor: seenKeys.size,
      received: records.length,
      refused: [{ index: 0, reason: "A refusal the layer gave." }],
    });
  });
  const presignStandIn = implement(presignUrl, ({ key }) =>
    Effect.succeed({
      expires_at: "2030-01-01T00:00:00Z",
      url: `${base}/${key}`,
    })
  );
  const worker = serve(...functions, ingestStandIn, presignStandIn).pipe(
    Layer.provide(importsLayer({ retryBase: "1 millis" })),
    Layer.provide(importSession.layer),
    Layer.provide(
      settings.of({
        batch_size: 2000,
        skip_types: [],
        sleep_gap_minutes: 120,
        time_zone: "",
        ...setup.settings,
      })
    ),
    Layer.provideMerge(
      testLayer({
        name: manifest.name,
        onEvent: (event) => {
          events.push(event);
        },
        ...(setup.intercept === undefined
          ? {}
          : { intercept: setup.intercept }),
        ...(setup.state === undefined ? {} : { state: setup.state }),
      })
    )
  );
  const result = await Effect.runPromise(
    Effect.result(effect({ kept })).pipe(Effect.provide(worker))
  );
  return { events, kept, records: kept.flat(), result };
};

/** Start an import and wait until it is no longer running, and its wide event is out. */
const importAndWait = (input: typeof importExport.input.Type) =>
  Effect.gen(function* importing() {
    const started = yield* call(importExport, input);
    const context = yield* Effect.context<IIIWorker>();
    let progress: Progress | undefined;
    yield* waitFor(
      "the import to end",
      call(getImport, { import: started.import }).pipe(
        Effect.map((now) => {
          progress = now;
          return now.status !== "running";
        }),
        Effect.orElseSucceed(() => false),
        Effect.provide(context)
      ),
      { seen: () => progress }
    );
    assert.ok(progress !== undefined, "the import was seen");
    return progress;
  });

const sessionEvents = (events: readonly WideEvent[]) =>
  events.filter((event) => event.action === "import");

const samples = (records: readonly HealthRecord[]) =>
  records.filter((record): record is SampleRecord => record.type === "sample");

/**
 * One wide event for the import, with counts; no wide event holds a name, a day, a value or
 * where the export came from.
 */
const assertImportEvent = async (
  events: readonly WideEvent[],
  sent: number
) => {
  await Effect.runPromise(
    waitFor("the import's wide event", () => sessionEvents(events).length > 0)
  );
  const [session] = sessionEvents(events);
  const summary = session?.import;
  assert.ok(
    typeof summary === "object" && summary !== null && "records_sent" in summary
  );
  assert.equal(summary.records_sent, sent);
  for (const event of events) {
    const text = JSON.stringify(event);
    for (const secret of [
      "Robin",
      "2024-03",
      "2016-11",
      "2025-05",
      "72.5",
      "0.96",
      "590.252",
      folder,
      base,
    ]) {
      assert.ok(
        !text.includes(secret),
        `${String(event.action)} holds ${secret}`
      );
    }
  }
};

await test("a zip from storage: every mapped type, in units the layer takes, from the right origin", async () => {
  const { events, records, result } = await run(() =>
    importAndWait({ object: { bucket: "imports", key: "exports/export.zip" } })
  );
  assert.ok(result._tag === "Success", String(result));
  const progress = result.success;
  assert.equal(progress.status, "done", progress.reason);
  assert.equal(progress.from, "object");
  assert.equal(progress.file, "export.zip");
  assert.equal(progress.bytes_read, zipped.byteLength);
  assert.equal(progress.bytes_total, zipped.byteLength);
  assert.equal(progress.records_seen, TOP_LEVEL);
  assert.equal(progress.records_sent, records.length);
  assert.equal(progress.exported, "2026-12-01 10:00:00 +0100");

  const kinds = new Set(samples(records).map((record) => record.kind));
  assert.deepEqual([...kinds].toSorted(), [
    "active_energy",
    "active_minutes",
    "basal_energy",
    "blood_glucose",
    "blood_pressure_diastolic",
    "blood_pressure_systolic",
    "body_fat",
    "body_temperature",
    "distance",
    "floors",
    "heart_rate",
    "height",
    "hrv_sdnn",
    "lean_mass",
    "mindful_minutes",
    "respiratory_rate",
    "resting_heart_rate",
    "skin_temperature",
    "spo2",
    "steps",
    "vo2_max",
    "walking_heart_rate",
    "weight",
  ]);
  for (const record of samples(records)) {
    assert.equal(
      typeof toCanonical(record.kind, record.value, record.unit),
      "number",
      record.kind
    );
  }
  const one = (kind: string) =>
    samples(records).filter((record) => record.kind === kind);
  assert.deepEqual(
    one("weight").map((record) => record.unit),
    ["kg", "lb"]
  );
  assert.deepEqual(
    one("distance").map((record) => record.unit),
    ["km", "mi"]
  );
  assert.deepEqual(
    one("active_energy").map((record) => record.unit),
    ["kJ", "kcal"]
  );
  assert.equal(
    toCanonical("spo2", one("spo2")[0]?.value ?? 0, one("spo2")[0]?.unit),
    96
  );
  assert.equal(
    toCanonical(
      "body_fat",
      one("body_fat")[0]?.value ?? 0,
      one("body_fat")[0]?.unit
    ),
    21
  );
  assert.equal(one("vo2_max")[0]?.unit, "ml/kg/min");
  assert.equal(one("skin_temperature")[0]?.unit, "degF");
  assert.equal(one("mindful_minutes")[0]?.value, 10);
  // A Correlation's Records and a workout's nested Records repeat top-level ones.
  assert.equal(one("blood_pressure_systolic").length, 1);
  assert.equal(one("heart_rate").length, 1);

  // iPhone and Watch stay two sources; a zone from HKTimeZone, else the offset Apple wrote.
  const [watchSteps, phoneSteps] = one("steps");
  assert.deepEqual(watchSteps?.origin, {
    app: WATCH_NAME,
    device: "Apple Watch",
  });
  assert.deepEqual(phoneSteps?.origin, { app: PHONE_NAME, device: "iPhone" });
  assert.equal(watchSteps?.time_zone, "Europe/Zurich");
  assert.equal(phoneSteps?.offset, 60);
  assert.equal(watchSteps?.start, "2024-03-10T07:00:00.000Z");
  assert.equal(watchSteps?.end, "2024-03-10T07:10:00.000Z");

  // Skipped by type, never failing the import.
  assert.deepEqual(progress.skipped_by_type, {
    HKQuantityTypeIdentifierBodyMass: 1,
    HKQuantityTypeIdentifierDietaryWater: 1,
  });
  assert.ok(progress.xml_errors >= 1, "the repeated startDate is stepped over");
  assert.deepEqual(progress.by_kind.steps, {
    count: 2,
    first: "2024-03-10",
    last: "2024-03-10",
  });
  assert.deepEqual(progress.by_kind.weight, {
    count: 2,
    first: "2024-03-10",
    last: "2024-03-11",
  });
  assert.deepEqual(progress.by_kind.workout, {
    count: 2,
    first: "2016-11-14",
    last: "2025-05-26",
  });
  assert.deepEqual(progress.by_kind.sleep, {
    count: 3,
    first: "2024-03-11",
    last: "2024-03-13",
  });
  assert.equal(progress.by_kind.active_minutes?.count, 2);

  await assertImportEvent(events, records.length);
});

await test("sleep: one record per night and source, stages in order, spans from anywhere in the file", async () => {
  const { records, result } = await run(() =>
    importAndWait({ path: path.join(folder, "export.zip") })
  );
  assert.ok(result._tag === "Success");
  const nights = records.filter(
    (record): record is SleepRecord => record.type === "sleep"
  );
  assert.equal(nights.length, 3);
  assert.equal(result.success.sleep_sessions, 3);
  const first = nights.find(
    (night) =>
      night.origin?.device === "Apple Watch" &&
      night.start === "2024-03-10T21:50:00.000Z"
  );
  assert.ok(first !== undefined);
  assert.equal(first.end, "2024-03-11T05:35:00.000Z");
  assert.deepEqual(
    first.stages.map((span) => span.stage),
    ["in_bed", "light", "deep", "rem", "awake", "light"]
  );
  assert.equal(first.time_zone, "Europe/Zurich");
  assert.match(first.key, /^sleep\/[\w-]{22}\/2024-03-10T21:50:00\.000Z$/u);
  const phone = nights.find((night) => night.origin?.app === PHONE_NAME);
  assert.deepEqual(
    phone?.stages.map((span) => span.stage),
    ["asleep"]
  );
});

await test("workouts in the old form and the new, and the activity summary as daily records", async () => {
  const { records, result } = await run(() =>
    importAndWait({ path: path.join(folder, "export.xml") })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.file, "export.xml");
  const workouts = records.filter(
    (record): record is WorkoutRecord => record.type === "workout"
  );
  const [old, recent] = workouts;
  assert.equal(old?.activity, "running");
  assert.ok(
    Math.abs((old?.distance ?? 0) - 0.4971749504535062 * 1609.344) < 1e-6
  );
  assert.ok(Math.abs((old?.energy ?? 0) - 48.745) < 1e-9);
  assert.equal(old?.time_zone, "America/Los_Angeles");
  assert.equal(recent?.activity, "strength");
  assert.ok(Math.abs((recent?.energy ?? 0) - 1313.89 / 4.184) < 1e-9);
  assert.equal(recent?.distance, 2500);
  assert.equal(recent?.heart_rate_average, 148.665);
  assert.equal(recent?.heart_rate_max, 171);
  assert.equal(recent?.time_zone, "Australia/Sydney");
  const daily = records.filter((record) => record.type === "daily");
  assert.deepEqual(daily, [
    {
      date: "2016-11-15",
      kind: "active_energy",
      origin: { app: "Activity" },
      type: "daily",
      unit: "kcal",
      value: 590.252,
    },
    {
      date: "2016-11-15",
      kind: "active_minutes",
      origin: { app: "Activity" },
      type: "daily",
      unit: "min",
      value: 68,
    },
  ]);
});

await test("importing the same export again hands in the same keys and changes nothing", async () => {
  const { kept, result } = await run((context) =>
    Effect.gen(function* twice() {
      const first = yield* importAndWait({
        path: path.join(folder, "export.zip"),
      });
      const keysOnce = context.kept
        .flat()
        .map((record) => ("key" in record ? record.key : ""));
      const second = yield* importAndWait({
        object: { bucket: "imports", key: "exports/export.zip" },
      });
      return { first, keysOnce, second };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const keysTwice = kept
    .flat()
    .map((record) => ("key" in record ? record.key : ""));
  assert.deepEqual(
    keysTwice.slice(result.success.keysOnce.length),
    result.success.keysOnce
  );
  assert.equal(result.success.first.changed, result.success.first.records_sent);
  assert.equal(result.success.second.changed, 0);
});

await test("a refused batch and refusals in an answer are counted; a timeout is tried again", async () => {
  let attempts = 0;
  const { kept, result } = await run(
    () => importAndWait({ path: path.join(folder, "export.zip") }),
    {
      answer: (_batch, index) => (index === 0 ? "refuse" : "ok"),
      intercept: ({ functionId }, proceed) => {
        if (functionId === ingest.id) {
          attempts += 1;
        }
        if (functionId === ingest.id && attempts === 2) {
          return Effect.fail(
            new CallFailed({
              code: "TIMEOUT",
              functionId,
              message: "timed out",
            })
          );
        }
        return proceed;
      },
      settings: { batch_size: 10 },
    }
  );
  assert.ok(result._tag === "Success");
  const progress = result.success;
  assert.equal(progress.status, "done");
  assert.equal(progress.batches, 4);
  assert.equal(kept.length, 4);
  assert.equal(progress.records_sent, 34);
  // The first batch whole, and one in each of the other three answers.
  assert.equal(progress.refused, 10 + 3);
  assert.deepEqual(progress.refusals, [
    "The store refused this batch.",
    "A refusal the layer gave.",
  ]);
});

await test("one import at a time; a second while the first runs is refused with ImportRunning", async () => {
  const { promise: held, resolve: release } =
    Promise.withResolvers<undefined>();
  const { result } = await run(
    () =>
      Effect.gen(function* busy() {
        const first = yield* call(importExport, {
          path: path.join(folder, "export.zip"),
        });
        const second = yield* Effect.flip(
          call(importExport, { path: path.join(folder, "export.xml") })
        );
        release(undefined);
        const listed = yield* call(listImports, {});
        return { first, listed, second };
      }),
    {
      intercept: ({ functionId }, proceed) =>
        functionId === ingest.id
          ? Effect.andThen(
              Effect.promise(async () => {
                await held;
              }),
              proceed
            )
          : proceed,
    }
  );
  assert.ok(result._tag === "Success");
  assert.ok(result.success.second instanceof ImportRunning);
  assert.equal(result.success.second.import, result.success.first.import);
  assert.equal(
    result.success.listed.imports[0]?.import,
    result.success.first.import
  );
});

await test("an export cut short fails, saying so: as XML, as a zip, and as a zip cut in a route after it", async () => {
  const { result } = await run(() =>
    Effect.gen(function* cutShort() {
      const xml = yield* importAndWait({ path: path.join(folder, "cut.xml") });
      const zip = yield* importAndWait({ path: path.join(folder, "cut.zip") });
      const afterExport = yield* importAndWait({
        path: path.join(folder, "cut-route.zip"),
      });
      return { afterExport, xml, zip };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { afterExport, xml, zip } = result.success;
  for (const progress of [xml, zip, afterExport]) {
    assert.equal(progress.status, "failed");
    assert.match(progress.reason ?? "", /cut short/u);
  }
  // Read up to the cut, and never done.
  assert.ok(xml.records_seen > 0 && xml.records_seen < TOP_LEVEL);
});

await test("an import whose source dies or is interrupted while it opens lets the next one in", async () => {
  let opens = 0;
  const { result } = await run(
    () =>
      Effect.gen(function* afterBrokenOpens() {
        const object = { bucket: "imports", key: "exports/export.zip" };
        const died = yield* Effect.exit(call(importExport, { object }));
        const interrupted = yield* Effect.exit(call(importExport, { object }));
        const next = yield* importAndWait({ object });
        return { died, interrupted, next };
      }),
    {
      intercept: ({ functionId }, proceed) => {
        if (functionId !== presignUrl.id) {
          return proceed;
        }
        opens += 1;
        if (opens === 1) {
          return Effect.die(new Error("the storage worker fell over"));
        }
        return opens === 2 ? Effect.interrupt : proceed;
      },
    }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.died._tag, "Failure");
  assert.equal(result.success.interrupted._tag, "Failure");
  assert.equal(result.success.next.status, "done", result.success.next.reason);
});

await test("refuses what is not an export, a relative path, and a missing object", async () => {
  const { result } = await run(() =>
    Effect.gen(function* refusals() {
      const relative = yield* Effect.flip(
        call(importExport, { path: "export.zip" })
      );
      const neither = yield* Effect.flip(call(importExport, {}));
      const missing = yield* Effect.flip(
        call(importExport, {
          object: { bucket: "imports", key: "nothing.zip" },
        })
      );
      const notes = yield* importAndWait({
        path: path.join(folder, "notes.txt"),
      });
      const unknown = yield* Effect.flip(call(getImport, { import: "nope" }));
      return { missing, neither, notes, relative, unknown };
    })
  );
  assert.ok(result._tag === "Success");
  const { missing, neither, notes, relative, unknown } = result.success;
  assert.ok(relative instanceof ImportRefused);
  assert.ok(neither instanceof ImportRefused);
  assert.ok(
    missing instanceof ImportRefused && missing.reason.includes("404"),
    JSON.stringify(missing)
  );
  assert.equal(notes.status, "failed");
  assert.match(notes.reason ?? "", /No Apple Health export found/u);
  assert.ok(unknown instanceof NoSuchImport);
});

await test("an import a restart cut short reads as failed, and the store says so too", async () => {
  const state = memoryState();
  const stale: Progress = {
    batches: 1,
    by_kind: {},
    bytes_read: 10,
    changed: 0,
    file: "export.zip",
    from: "path",
    import: "before",
    records_seen: 5,
    records_sent: 5,
    refusals: [],
    refused: 0,
    skipped_by_type: {},
    sleep_sessions: 0,
    started: "2026-12-01T10:00:00.000Z",
    status: "running",
    workouts: 0,
    xml_errors: 0,
  };
  await run(
    () =>
      call(stateSet, { key: "before", scope: "apple-health", value: stale }),
    { state }
  );
  const { result } = await run(
    () =>
      Effect.gen(function* afterRestart() {
        const progress = yield* call(getImport, { import: "before" });
        const context = yield* Effect.context<IIIWorker>();
        // The worker marks it failed in the store as it starts, in the background.
        yield* waitFor(
          "the stored import to read failed",
          call(stateGet, { key: "before", scope: "apple-health" }).pipe(
            Effect.map(
              (value) =>
                typeof value === "object" &&
                value !== null &&
                "status" in value &&
                value.status === "failed"
            ),
            Effect.orElseSucceed(() => false),
            Effect.provide(context)
          )
        );
        return progress;
      }),
    { state }
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.status, "failed");
  assert.match(result.success.reason ?? "", /Import the same export again/u);
});
