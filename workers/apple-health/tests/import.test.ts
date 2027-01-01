import assert from "node:assert/strict";

import { Effect, Result, Schema } from "effect";
import type { WideEvent } from "evlog";
import { strToU8, zipSync } from "fflate";
import { ingest, toCanonical } from "health/contracts";
import type {
  HealthRecord,
  SampleRecord,
  SleepRecord,
  WorkoutRecord,
} from "health/contracts";
import { CallFailed, call, eventText, memoryState, waitFor } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { getObject, headObject } from "iii-effect-adapters/storage";
import { stateGet, stateSet } from "iii-effect/state";
import { test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import {
  getImport,
  importExport,
  ImportRefused,
  ImportRunning,
  listImports,
  NoSuchImport,
} from "../src/contracts.ts";
import type { ImportProgress } from "../src/contracts.ts";
import { CHUNK } from "../src/source.ts";
import { exportXml, PHONE_NAME, TOP_LEVEL, WATCH_NAME } from "./fixture.ts";
import {
  BUCKET,
  bucket,
  importAndWait,
  run,
  storageFailure,
} from "./harness.ts";

const xmlBytes = strToU8(exportXml);
// The export as a zip, as the Health app writes it: an ECG, the clinical document, and routes,
// one stored uncompressed and large enough that the zip takes several ranged reads.
const bigRoute = strToU8(`<gpx>${"<trkpt/>".repeat(640_000)}</gpx>`);
const zipped = zipSync({
  "apple_health_export/electrocardiograms/ecg_2024-03-10.csv":
    strToU8("Name,Test\n"),
  "apple_health_export/export.xml": xmlBytes,
  "apple_health_export/export_cda.xml": strToU8(
    '<?xml version="1.0"?><ClinicalDocument><HealthData/></ClinicalDocument>'
  ),
  "apple_health_export/workout-routes/route_2024-03-10.gpx": [
    bigRoute,
    { level: 0 },
  ],
});
// Exports cut short, as an upload or a copy that stopped would leave them: the XML at half its
// length, a zip of the XML alone cut inside it, and the export whole with a route after it cut.
const zippedXml = zipSync({ "apple_health_export/export.xml": xmlBytes });
const route = strToU8(`<gpx>${"<trkpt/>".repeat(20_000)}</gpx>`);
const withRoute = zipSync({
  "apple_health_export/export.xml": xmlBytes,
  "apple_health_export/workout-routes/route_2024-03-10.gpx": [
    route,
    { level: 0 },
  ],
});
const objects = bucket({
  "cut-route.zip": withRoute.slice(
    0,
    withRoute.byteLength - Math.floor(route.byteLength / 2)
  ),
  "cut.xml": xmlBytes.slice(0, Math.floor(xmlBytes.byteLength / 2)),
  "cut.zip": zippedXml.slice(0, Math.floor(zippedXml.byteLength * 0.6)),
  "export.xml": xmlBytes,
  "exports/export.zip": zipped,
  "notes.txt": strToU8("not an export"),
});

const samples = (records: readonly HealthRecord[]) =>
  records.filter((record): record is SampleRecord => record.type === "sample");

/** One wide event for the import, with counts; no wide event holds a name, a day, a value or the bucket. */
/** The part of the import's wide event these tests read. */
const ImportSummary = Schema.Struct({
  ignored_elements: Schema.Int,
  ignored_names: Schema.Int,
  records_sent: Schema.Int,
});
/** An import the store holds as failed. */
const StoredFailed = Schema.Struct({ status: Schema.Literal("failed") });

// The runtime stamps both the event and the session. Either clock can
// contain a sample value such as 0.96 by chance.
const importEventText = (event: WideEvent) => {
  if (!Schema.is(Schema.JsonObject)(event.session)) {
    return eventText([event]);
  }
  const { opened: _opened, ...session } = event.session;
  return eventText([{ ...event, session }]);
};

test("the import privacy check distinguishes runtime timestamps from sample values", () => {
  const timestamp = "2026-12-17T19:32:40.960Z";
  const event: WideEvent = {
    timestamp,
    level: "info",
    service: "test",
    environment: "test",
    session: { opened: timestamp },
  };
  assert.ok(!importEventText(event).includes("0.96"));
  for (const field of [
    { import: { value: 0.96 } },
    { session: { opened: timestamp, value: "0.96" } },
  ]) {
    assert.ok(importEventText({ ...event, ...field }).includes("0.96"));
  }
});

const assertImportEvent = async (
  events: readonly WideEvent[],
  sent: number,
  ignored: { readonly elements: number; readonly names: number }
) => {
  const sessions = () => events.filter((event) => event.action === "import");
  await Effect.runPromise(
    waitFor("the import's wide event", () => sessions().length > 0)
  );
  const summary = Schema.decodeUnknownSync(ImportSummary)(
    sessions()[0]?.import
  );
  assert.equal(summary.records_sent, sent);
  // The elements left are counted on the event; their names stay in state and the progress.
  assert.equal(summary.ignored_elements, ignored.elements);
  assert.equal(summary.ignored_names, ignored.names);
  for (const event of events) {
    const text = importEventText(event);
    for (const secret of [
      WATCH_NAME,
      PHONE_NAME,
      "2024-03",
      "2016-11",
      "2025-05",
      "72.5",
      "0.96",
      "590.252",
      BUCKET,
      "export.zip",
      "HKQuantityTypeIdentifier",
      "hrv_sdnn",
      "Audiogram",
      "VisionPrescription",
      "ClinicalRecord",
      "ignored_by_element",
    ]) {
      assert.ok(
        !text.includes(secret),
        `${String(event.action)} holds ${secret}`
      );
    }
  }
};

test("a zip from storage, read in ranges: every mapped type, in units the layer takes, from the right origin", async () => {
  const { events, providers, ranges, records, result } = await run(
    () => importAndWait("exports/export.zip"),
    { objects }
  );
  assert.ok(result._tag === "Success", String(result));
  const progress = result.success;
  assert.equal(progress.status, "done", progress.reason);
  // A hash of where it came from, never the key.
  assert.match(progress.key_hash, /^[\w-]{22}$/u);
  assert.ok(!JSON.stringify(progress).includes("export.zip"));
  assert.equal(progress.bytes_read, zipped.byteLength);
  assert.equal(progress.bytes_total, zipped.byteLength);
  assert.equal(progress.xml_bytes, xmlBytes.byteLength);
  assert.equal(progress.records_seen, TOP_LEVEL);
  assert.equal(progress.records_sent, records.length);
  assert.equal(progress.exported, "2026-12-01 10:00:00 -0600");

  // Read through storage's own functions, one range after the other, each within the cap.
  assert.ok(zipped.byteLength > 2 * CHUNK);
  assert.equal(ranges.length, Math.ceil(zipped.byteLength / CHUNK));
  let next = 0;
  for (const range of ranges) {
    assert.equal(range.offset, next);
    assert.ok(range.length <= CHUNK);
    next += range.length;
  }
  assert.equal(next, zipped.byteLength);

  // Every batch came from inside this worker's invocation, so the layer names the provider.
  assert.ok(providers.length > 0);
  assert.deepEqual(new Set(providers), new Set([manifest.name]));
  assert.equal(manifest.name, "apple-health");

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
    assert.ok(
      Result.isSuccess(toCanonical(record.kind, record.value, record.unit)),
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
  const [spo2] = one("spo2");
  assert.equal(
    Result.getOrUndefined(toCanonical("spo2", spo2?.value ?? 0, spo2?.unit)),
    96
  );
  const [fat] = one("body_fat");
  assert.equal(
    Result.getOrUndefined(toCanonical("body_fat", fat?.value ?? 0, fat?.unit)),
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
  assert.equal(watchSteps?.time_zone, "America/Chicago");
  assert.equal(phoneSteps?.offset, -360);
  assert.equal(watchSteps?.start, "2024-03-10T14:00:00.000Z");
  assert.equal(watchSteps?.end, "2024-03-10T14:10:00.000Z");

  // Skipped by type, never failing the import.
  assert.deepEqual(progress.skipped_by_type, {
    HKQuantityTypeIdentifierBodyMass: 1,
    HKQuantityTypeIdentifierDietaryWater: 1,
  });
  assert.ok(progress.xml_errors >= 1, "the repeated startDate is stepped over");
  // What the import read and left, by element: each has a read of its own.
  assert.deepEqual(progress.ignored_by_element, {
    Audiogram: 1,
    ClinicalRecord: 1,
    Correlation: 1,
    Me: 1,
    "Record/HeartRateVariabilityMetadataList": 1,
    "Record/MetadataEntry": 1,
    VisionPrescription: 1,
    "Workout/Record": 1,
    "Workout/WorkoutActivity": 1,
    "Workout/WorkoutEvent": 1,
  });
  const byKind = progress.by_kind ?? {};
  assert.deepEqual(byKind.steps, {
    count: 2,
    first: "2024-03-10",
    last: "2024-03-10",
  });
  assert.deepEqual(byKind.weight, {
    count: 2,
    first: "2024-03-10",
    last: "2024-03-11",
  });
  assert.deepEqual(byKind.workout, {
    count: 2,
    first: "2016-11-14",
    last: "2025-05-26",
  });
  assert.deepEqual(byKind.sleep, {
    count: 3,
    first: "2024-03-11",
    last: "2024-03-13",
  });
  assert.equal(byKind.active_minutes?.count, 2);

  await assertImportEvent(events, records.length, { elements: 10, names: 10 });
});

test("sleep: one record per night and source, stages in order, spans from anywhere in the file", async () => {
  const { records, result } = await run(
    () => importAndWait("exports/export.zip"),
    { objects }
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
      night.start === "2024-03-11T04:50:00.000Z"
  );
  assert.ok(first !== undefined);
  assert.equal(first.end, "2024-03-11T12:35:00.000Z");
  assert.deepEqual(
    first.stages.map((span) => span.stage),
    ["in_bed", "light", "deep", "rem", "awake", "light"]
  );
  assert.equal(first.time_zone, "America/Chicago");
  assert.match(first.key, /^sleep\/[\w-]{22}\/2024-03-11T04:50:00\.000Z$/u);
  const phone = nights.find((night) => night.origin?.app === PHONE_NAME);
  assert.deepEqual(
    phone?.stages.map((span) => span.stage),
    ["asleep"]
  );
});

test("workouts in the old form and the new, and the activity summary as daily records", async () => {
  const { records, result } = await run(() => importAndWait("export.xml"), {
    objects,
  });
  assert.ok(result._tag === "Success");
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

test("importing the same export again hands in the same keys and changes nothing", async () => {
  const { kept, result } = await run(
    (context) =>
      Effect.gen(function* twice() {
        const first = yield* importAndWait("exports/export.zip");
        const keysOnce = context.kept
          .flat()
          .map((record) => ("key" in record ? record.key : ""));
        const second = yield* importAndWait("exports/export.zip");
        return { first, keysOnce, second };
      }),
    { objects }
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

test("a refused batch and refusals in an answer are counted; a timeout is tried again", async () => {
  let attempts = 0;
  const { kept, result } = await run(
    () => importAndWait("exports/export.zip"),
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
      objects,
      settings: { batch_size: 10 },
    }
  );
  assert.ok(result._tag === "Success");
  const progress = result.success;
  assert.equal(progress.status, "done");
  assert.equal(progress.batches, 4);
  assert.equal(kept.length, 4);
  assert.equal(progress.records_sent, 34);
  // No batch past batch_size; the first batch whole, and one in each of the other three answers.
  assert.ok(kept.every((batch) => batch.length <= 10));
  assert.equal(progress.refused, (kept[0]?.length ?? 0) + 3);
  assert.deepEqual(progress.refusals, [
    "The store refused this batch.",
    "A refusal the layer gave.",
  ]);
});

test("one import at a time; a second while the first runs is refused with ImportRunning", async () => {
  const { promise: held, resolve: release } =
    Promise.withResolvers<undefined>();
  const { result } = await run(
    () =>
      Effect.gen(function* busy() {
        const first = yield* call(importExport, {
          bucket: BUCKET,
          key: "exports/export.zip",
        });
        const second = yield* Effect.flip(
          call(importExport, { bucket: BUCKET, key: "export.xml" })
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
      objects,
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

test("an export cut short fails, saying so: as XML, as a zip, and as a zip cut in a route after it", async () => {
  const { result } = await run(
    () =>
      Effect.gen(function* cutShort() {
        const xml = yield* importAndWait("cut.xml");
        const zip = yield* importAndWait("cut.zip");
        const afterExport = yield* importAndWait("cut-route.zip");
        return { afterExport, xml, zip };
      }),
    { objects }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { afterExport, xml, zip } = result.success;
  for (const progress of [xml, zip, afterExport]) {
    assert.equal(progress.status, "failed");
    assert.equal(progress.failure, "cut_short");
    assert.match(progress.reason ?? "", /cut short/u);
  }
  // Read up to the cut, and never done.
  assert.ok(xml.records_seen > 0 && xml.records_seen < TOP_LEVEL);
});

test("an object that changes while it is read fails the import; a range read that times out is tried again", async () => {
  let reads = 0;
  const changing = bucket({ "exports/export.zip": zipped });
  const { result } = await run(
    () =>
      Effect.gen(function* reads2() {
        const retried = yield* importAndWait("exports/export.zip");
        const changed = yield* importAndWait("exports/export.zip");
        return { changed, retried };
      }),
    {
      intercept: ({ functionId }, proceed) => {
        if (functionId !== getObject.id) {
          return proceed;
        }
        reads += 1;
        if (reads === 2) {
          return Effect.fail(
            new CallFailed({
              code: "TIMEOUT",
              functionId,
              message: "timed out",
            })
          );
        }
        const stored = changing.get("exports/export.zip");
        // The second import: replaced after its first range.
        if (stored !== undefined && reads === 6) {
          stored.etag = '"etag-new"';
        }
        return proceed;
      },
      objects: changing,
    }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.retried.status, "done");
  assert.equal(result.success.changed.status, "failed");
  assert.equal(result.success.changed.failure, "read_failed");
  assert.match(
    result.success.changed.reason ?? "",
    /changed while it was read/u
  );
});

test("an import whose source dies or is interrupted while it opens lets the next one in", async () => {
  let opens = 0;
  const { result } = await run(
    () =>
      Effect.gen(function* afterBrokenOpens() {
        const input = { bucket: BUCKET, key: "exports/export.zip" };
        const died = yield* Effect.exit(call(importExport, input));
        const interrupted = yield* Effect.exit(call(importExport, input));
        const next = yield* importAndWait("exports/export.zip");
        return { died, interrupted, next };
      }),
    {
      intercept: ({ functionId }, proceed) => {
        if (functionId !== headObject.id) {
          return proceed;
        }
        opens += 1;
        if (opens === 1) {
          return Effect.die(new Error("the storage worker fell over"));
        }
        return opens === 2 ? Effect.interrupt : proceed;
      },
      objects,
    }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.died._tag, "Failure");
  assert.equal(result.success.interrupted._tag, "Failure");
  assert.equal(result.success.next.status, "done", result.success.next.reason);
});

test("refuses a missing object and a missing storage worker; what is not an export fails", async () => {
  const { result } = await run(
    () =>
      Effect.gen(function* refusals() {
        const missing = yield* Effect.flip(
          call(importExport, { bucket: BUCKET, key: "nothing.zip" })
        );
        const otherBucket = yield* Effect.flip(
          call(importExport, { bucket: "elsewhere", key: "export.xml" })
        );
        const notes = yield* importAndWait("notes.txt");
        const unknown = yield* Effect.flip(call(getImport, { import: "nope" }));
        return { missing, notes, otherBucket, unknown };
      }),
    { objects }
  );
  assert.ok(result._tag === "Success");
  const { missing, notes, otherBucket, unknown } = result.success;
  assert.ok(missing instanceof ImportRefused, JSON.stringify(missing));
  assert.equal(missing.reason, "No object at that bucket and key.");
  assert.ok(otherBucket instanceof ImportRefused);
  assert.match(otherBucket.reason, /^Exports are read from one bucket only/u);
  assert.equal(notes.status, "failed");
  assert.equal(notes.failure, "not_an_export");
  assert.match(notes.reason ?? "", /No Apple Health export found/u);
  assert.ok(unknown instanceof NoSuchImport);

  const { result: noStorage } = await run(
    () =>
      Effect.flip(
        call(importExport, { bucket: BUCKET, key: "exports/export.zip" })
      ),
    {
      intercept: ({ functionId }, proceed) =>
        functionId === headObject.id
          ? Effect.fail(
              new CallFailed({
                code: "function_not_found",
                functionId,
                message: "not registered",
              })
            )
          : proceed,
      objects,
    }
  );
  assert.ok(noStorage._tag === "Success");
  assert.ok(noStorage.success instanceof ImportRefused);
  assert.match(noStorage.success.reason, /compose::add worker=storage/u);

  const { result: unavailable } = await run(
    () =>
      Effect.flip(
        call(importExport, { bucket: BUCKET, key: "exports/export.zip" })
      ),
    {
      intercept: ({ functionId }, proceed) =>
        functionId === headObject.id
          ? Effect.fail(
              storageFailure(functionId, {
                bucket: BUCKET,
                code: "BUCKET_UNAVAILABLE",
                message: "no answer",
                stage: "endpoint",
              })
            )
          : proceed,
      objects,
    }
  );
  assert.ok(unavailable._tag === "Success");
  assert.ok(unavailable.success instanceof ImportRefused);
  assert.equal(
    unavailable.success.reason,
    "storage::headObject failed (BUCKET_UNAVAILABLE)."
  );
});

test("an import a restart cut short reads as failed, and the store says so too", async () => {
  const state = memoryState();
  const stale: ImportProgress = {
    batches: 1,
    by_kind: {},
    bytes_read: 10,
    bytes_total: 20,
    changed: 0,
    ignored_by_element: {},
    import: "before",
    key_hash: "AAAAAAAAAAAAAAAAAAAAAA",
    records_seen: 5,
    records_sent: 5,
    refusals: [],
    refused: 0,
    skipped_by_type: {},
    sleep_nights_skipped: 0,
    sleep_sessions: 0,
    started: "2026-12-01T10:00:00.000Z",
    status: "running",
    workouts: 0,
    xml_bytes: 10,
    xml_errors: 0,
  };
  await run(
    () =>
      call(stateSet, { key: "before", scope: "apple-health", value: stale }),
    { objects, state }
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
            Effect.map((value) => Schema.is(StoredFailed)(value)),
            Effect.orElseSucceed(() => false),
            Effect.provide(context)
          )
        );
        return progress;
      }),
    { objects, state }
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.status, "failed");
  assert.equal(result.success.failure, "interrupted");
  assert.match(result.success.reason ?? "", /Import the same export again/u);
});
