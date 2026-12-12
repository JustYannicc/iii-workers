// What the layer has no kind for, read from export.xml where it is: Me, audiograms, vision
// prescriptions, HRV beat-to-beat lists, workout events and activities, metadata and records of
// other types, each as Apple wrote it, a page at a time, through an import's caps, one read at a
// time, and with nothing of it in a wide event.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect } from "effect";
import type { WideEvent } from "evlog";
import { strToU8, zipSync } from "fflate";
import { call } from "iii-effect";

import {
  ExportUnreadable,
  getCharacteristics,
  listAudiograms,
  listHrvBeats,
  listMetadata,
  listOtherRecords,
  listVisionPrescriptions,
  listWorkoutEvents,
} from "../src/contracts.ts";
import { ExportReads, exportReadsLayer } from "../src/scan.ts";
import { CHUNK, getObject } from "../src/source.ts";
import { exportXml, WATCH_NAME } from "./fixture.ts";
import { BUCKET, bucket, run } from "./harness.ts";

// The export first, then a route stored whole, so the zip is several ranges long.
const route = strToU8(`<gpx>${"<trkpt/>".repeat(640_000)}</gpx>`);
const zipped = zipSync({
  "apple_health_export/export.xml": strToU8(exportXml),
  "apple_health_export/workout-routes/route_2024-03-10.gpx": [
    route,
    { level: 0 },
  ],
});
// Two MiB of records before the audiogram: past a read budget of one.
const large = strToU8(
  `<HealthData>\n${'<Record type="HKQuantityTypeIdentifierStepCount" value="1"/>\n'.repeat(40_000)}<Audiogram/>\n</HealthData>\n`
);
const objects = bucket({
  "deep.zip": zipSync({
    "export.xml": strToU8(`<HealthData>${"<a>".repeat(100_000)}`),
  }),
  "export.xml": strToU8(exportXml),
  "export.zip": zipped,
  "large.xml": large,
  "notes.txt": strToU8("not an export"),
});
const at = { bucket: BUCKET, key: "export.zip" };

/** Nothing a read returns, nor where it read it, is in a wide event: counts only. */
const assertQuiet = (events: readonly WideEvent[]) => {
  assert.ok(events.length > 0);
  const text = JSON.stringify(events);
  for (const secret of [
    WATCH_NAME,
    "1990-01-01",
    "dBHL",
    "-1.25",
    "Hearing Test",
    "HKQuantityTypeIdentifier",
    "HKMetadataKey",
    "HKWorkoutEventType",
    "America/",
    "8:00:01",
    BUCKET,
    "export.zip",
  ]) {
    assert.ok(!text.includes(secret), secret);
  }
};

await test("Me is read from the start of the export, without reading it through", async () => {
  const { events, ranges, result } = await run(
    () => call(getCharacteristics, at),
    { objects }
  );
  assert.ok(result._tag === "Success", String(result));
  const me = result.success;
  assert.equal(me.found, true);
  assert.equal(me.date_of_birth, "1990-01-01");
  assert.equal(me.biological_sex, "HKBiologicalSexNotSet");
  assert.equal(me.blood_type, "HKBloodTypeNotSet");
  assert.equal(me.skin_type, "HKFitzpatrickSkinTypeNotSet");
  assert.equal(
    me.attributes.HKCharacteristicTypeIdentifierCardioFitnessMedicationsUse,
    "None"
  );
  assert.ok(zipped.byteLength > 2 * CHUNK);
  assert.equal(ranges.length, 1, "the first range only");
  assertQuiet(events);
});

await test("audiograms and vision prescriptions, each with every part as Apple wrote it", async () => {
  const { events, result } = await run(
    () =>
      Effect.all([
        call(listAudiograms, at),
        call(listVisionPrescriptions, { bucket: BUCKET, key: "export.xml" }),
      ]),
    { objects }
  );
  assert.ok(result._tag === "Success", String(result));
  const [{ audiograms, next_offset }, { prescriptions }] = result.success;
  assert.equal(next_offset, undefined);
  assert.equal(audiograms.length, 1);
  assert.equal(audiograms[0]?.attributes.sourceName, "Hearing Test");
  assert.deepEqual(
    audiograms[0]?.children.map((child) => [
      child.path,
      child.attributes.frequencyValue,
      child.attributes.rightEarValue,
    ]),
    [
      ["SensitivityPoint", "500", "20"],
      ["SensitivityPoint", "1000", "25"],
    ]
  );
  assert.equal(prescriptions.length, 1);
  assert.equal(
    prescriptions[0]?.attributes.type,
    "HKVisionPrescriptionTypeGlasses"
  );
  assert.deepEqual(
    prescriptions[0]?.children.map((child) => [
      child.path,
      child.attributes.sphere,
    ]),
    [
      ["RightEye", "-1.25"],
      ["LeftEye", "-1.5"],
    ]
  );
  assertQuiet(events);
});

await test("HRV beat-to-beat lists, workout events and activities, with what places them", async () => {
  const { events, result } = await run(
    () => Effect.all([call(listHrvBeats, at), call(listWorkoutEvents, at)]),
    { objects }
  );
  assert.ok(result._tag === "Success", String(result));
  const [{ readings }, { workouts }] = result.success;
  assert.equal(readings.length, 1);
  assert.equal(readings[0]?.record.value, "45");
  assert.equal(readings[0]?.record.sourceName, WATCH_NAME);
  assert.deepEqual(readings[0]?.beats, [{ bpm: "70", time: "8:00:01.00 AM" }]);

  assert.deepEqual(
    workouts.map((workout) => [
      workout.workout.workoutActivityType,
      workout.events.map((event) => event.path),
    ]),
    [
      ["HKWorkoutActivityTypeRunning", ["WorkoutEvent"]],
      [
        "HKWorkoutActivityTypeTraditionalStrengthTraining",
        [
          "WorkoutActivity",
          "WorkoutActivity/WorkoutEvent",
          "WorkoutActivity/WorkoutStatistics",
        ],
      ],
    ]
  );
  assert.equal(
    workouts[0]?.events[0]?.attributes.type,
    "HKWorkoutEventTypePause"
  );
  assertQuiet(events);
});

await test("metadata and records of other types, by type, by window and a page at a time", async () => {
  const { events, result } = await run(
    () =>
      Effect.all([
        call(listMetadata, {
          ...at,
          type: "HKQuantityTypeIdentifierHeartRate",
        }),
        call(listMetadata, { ...at, limit: 2 }),
        call(listMetadata, { ...at, limit: 2, offset: 2 }),
        call(listMetadata, {
          ...at,
          from: "2016-01-01T00:00:00Z",
          to: "2017-01-01T00:00:00Z",
        }),
        call(listOtherRecords, at),
        call(listOtherRecords, {
          ...at,
          type: "HKQuantityTypeIdentifierBodyMass",
        }),
      ]),
    { objects }
  );
  assert.ok(result._tag === "Success", String(result));
  const [heart, first, second, window, other, mass] = result.success;
  assert.deepEqual(heart.elements, [
    {
      attributes: heart.elements[0]?.attributes ?? {},
      element: "Record",
      metadata: [{ key: "HKMetadataKeyHeartRateMotionContext", value: "0" }],
    },
  ]);
  assert.equal(heart.next_offset, undefined);
  assert.equal(first.elements.length, 2);
  assert.equal(first.next_offset, 2);
  assert.equal(second.elements.length, 2);
  assert.notDeepEqual(second.elements[0], first.elements[0]);
  assert.deepEqual(
    window.elements.map((each) => [each.element, each.metadata[0]?.value]),
    [["Workout", "America/Los_Angeles"]]
  );
  assert.deepEqual(
    other.records.map((record) => record.attributes.type),
    ["HKQuantityTypeIdentifierDietaryWater"]
  );
  assert.deepEqual(
    mass.records.map((record) => record.attributes.unit),
    ["kg", "lb", "oz"]
  );
  assertQuiet(events);
});

await test("a read fails plainly on a missing object, a file that is not an export, and a capped one", async () => {
  const { result } = await run(
    () =>
      Effect.all([
        Effect.flip(
          call(listAudiograms, { bucket: BUCKET, key: "missing.zip" })
        ),
        Effect.flip(call(listAudiograms, { bucket: BUCKET, key: "notes.txt" })),
        Effect.flip(
          call(getCharacteristics, { bucket: BUCKET, key: "deep.zip" })
        ),
      ]),
    { objects }
  );
  assert.ok(result._tag === "Success", String(result));
  const [missing, notes, deep] = result.success;
  assert.ok(missing instanceof ExportUnreadable);
  assert.match(missing.reason, /No object/u);
  assert.ok(notes instanceof ExportUnreadable);
  assert.match(notes.reason, /No Apple Health export found/u);
  assert.ok(deep instanceof ExportUnreadable);
  assert.match(deep.reason, /nest more than 16/u);
});

await test("a read that outlasts read_seconds stops on the worker and says why, whatever the caller waits", async () => {
  const { result } = await run(() => Effect.flip(call(listAudiograms, at)), {
    // Storage that never answers a range: only the read's own bound ends the call.
    intercept: ({ functionId }, proceed) =>
      functionId === getObject.id ? Effect.never : proceed,
    objects,
    settings: { read_seconds: 1 },
  });
  assert.ok(result._tag === "Success", String(result));
  assert.ok(result.success instanceof ExportUnreadable, String(result.success));
  assert.match(
    result.success.reason,
    /stopped after 1 seconds \(read_seconds\)/u
  );
  assert.match(result.success.reason, /every page is read from the start/u);
});

await test("a read stops at read_max_mib of XML and says so, whatever the import may read", async () => {
  assert.ok(large.byteLength > 2 * 1024 * 1024);
  const { result } = await run(
    () =>
      Effect.flip(call(listAudiograms, { bucket: BUCKET, key: "large.xml" })),
    { objects, settings: { max_xml_mib: 1024, read_max_mib: 1 } }
  );
  assert.ok(result._tag === "Success", String(result));
  assert.ok(result.success instanceof ExportUnreadable, String(result.success));
  assert.match(result.success.reason, /1 MiB, the read_max_mib setting/u);
});

await test("reads of the export run one at a time", async () => {
  let active = 0;
  let most = 0;
  const read = Effect.gen(function* reading() {
    active += 1;
    most = Math.max(most, active);
    for (let turn = 0; turn < 5; turn += 1) {
      yield* Effect.yieldNow;
    }
    active -= 1;
  });
  const both = (through: (effect: typeof read) => typeof read) =>
    Effect.all([through(read), through(read), through(read)], {
      concurrency: "unbounded",
    });
  await Effect.runPromise(both((effect) => effect));
  assert.equal(most, 3, "without the gate the three overlap");
  most = 0;
  await Effect.runPromise(
    Effect.gen(function* gated() {
      const reads = yield* ExportReads;
      yield* both((effect) => reads.one(effect));
    }).pipe(Effect.provide(exportReadsLayer))
  );
  assert.equal(most, 1);
});
