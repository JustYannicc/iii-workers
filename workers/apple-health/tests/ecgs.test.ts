// ECGs read from the export where they are: the zip's directory and the one file asked for, by
// ranged reads, never the whole export, in plain and zip64 form; the name and date of birth Apple
// writes into each are never returned. And every part of an export another route reaches has a
// function that refuses, saying where to go instead, reading nothing.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { strToU8, zipSync } from "fflate";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  ExportUnreadable,
  getEcg,
  listClinicalRecords,
  listEcgs,
  listNestedRecords,
  listWorkoutRoutes,
  NoSuchEcg,
  NOT_OFFERED,
  NotOffered,
} from "../src/contracts.ts";
import { MAX_DIRECTORY } from "../src/zip-index.ts";
import { exportXml } from "./fixture.ts";
import { BUCKET, bucket, run } from "./harness.ts";
import { toZip64 } from "./zip64.ts";

const PERSON = "Test Person";
const BORN = "Jan 1, 1990";
const SAMPLES = 15_360;
const voltages = Array.from(
  { length: SAMPLES },
  (_, index) => Math.round(Math.sin(index / 20) * 400_000) / 1000
);

// As the ECG app writes it: the person's name and birth date first, then the recording's facts,
// then one voltage per line.
const ecgCsv = (classification: string, symptoms: string) =>
  [
    `Name,${PERSON}`,
    `Date of Birth,"${BORN}"`,
    "Recorded Date,2024-03-10 08:00:00 -0600",
    `Classification,${classification}`,
    `Symptoms,${symptoms}`,
    "Software Version,1.90",
    'Device,"Watch6,2"',
    "Sample Rate,512 hertz",
    ",",
    "Lead,Lead I",
    "Unit,µV",
    ",",
    ...voltages.map((value) => `${value},`),
    "",
  ].join("\n");

const route = strToU8(`<gpx>${"<trkpt/>".repeat(640_000)}</gpx>`);
const zipped = zipSync({
  "apple_health_export/electrocardiograms/ecg_2024-03-10.csv": strToU8(
    ecgCsv("Sinus Rhythm", "")
  ),
  "apple_health_export/electrocardiograms/ecg_2024-03-11_1.csv": strToU8(
    ecgCsv("Atrial Fibrillation", '"Rapid, pounding, or fluttering heartbeat"')
  ),
  "apple_health_export/export.xml": strToU8(exportXml),
  "apple_health_export/workout-routes/route_2024-03-10.gpx": [
    route,
    { level: 0 },
  ],
});
// More files than a directory of MAX_DIRECTORY holds: 40,000 ECGs with long names.
const crowded = zipSync(
  Object.fromEntries(
    Array.from({ length: 40_000 }, (_, index) => [
      `electrocardiograms/${"e".repeat(200)}${index}.csv`,
      new Uint8Array(0),
    ])
  )
);
const objects = bucket({
  "crowded.zip": crowded,
  "export.xml": strToU8(exportXml),
  "export.zip": zipped,
  "export64.zip": toZip64(zipped),
});

const listed = [
  {
    bytes: strToU8(ecgCsv("Sinus Rhythm", "")).byteLength,
    day: "2024-03-10",
    ecg: "ecg_2024-03-10.csv",
  },
  {
    bytes: strToU8(
      ecgCsv(
        "Atrial Fibrillation",
        '"Rapid, pounding, or fluttering heartbeat"'
      )
    ).byteLength,
    day: "2024-03-11",
    ecg: "ecg_2024-03-11_1.csv",
  },
];

const readsEcgs = (key: string) => async () => {
  const { ranges, result } = await run(
    () =>
      Effect.all([
        call(listEcgs, { bucket: BUCKET, key }),
        call(getEcg, { bucket: BUCKET, ecg: "ecg_2024-03-11_1.csv", key }),
      ]),
    { objects }
  );
  assert.ok(result._tag === "Success", String(result));
  const [list, ecg] = result.success;
  assert.deepEqual(list.ecgs, listed);

  assert.equal(ecg.ecg, "ecg_2024-03-11_1.csv");
  assert.equal(ecg.classification, "Atrial Fibrillation");
  assert.equal(ecg.symptoms, "Rapid, pounding, or fluttering heartbeat");
  assert.equal(ecg.recorded, "2024-03-10 08:00:00 -0600");
  assert.equal(ecg.device, "Watch6,2");
  assert.equal(ecg.sample_rate_hz, 512);
  assert.equal(ecg.lead, "Lead I");
  assert.equal(ecg.unit, "µV");
  assert.equal(ecg.software_version, "1.90");
  assert.deepEqual(ecg.voltages, voltages.slice(0, 3600));
  assert.equal(ecg.next_offset, 3600);
  assert.ok(Buffer.byteLength(JSON.stringify(ecg)) < 100_000);

  // The name and birth date are in the file and never in the answer.
  const text = JSON.stringify(ecg);
  assert.ok(!text.includes(PERSON));
  assert.ok(!text.includes("1990"));

  // A few ranges: the end, the directory, one header and one file; not the route before it.
  const read = ranges.reduce((sum, range) => sum + range.length, 0);
  assert.ok(zipped.byteLength > 4 * 1024 * 1024);
  assert.ok(read < 300 * 1024, `read ${read} of ${zipped.byteLength}`);
};

test(
  "lists and reads ECGs from the zip's directory, never the whole export",
  readsEcgs("export.zip")
);
test(
  "the same from a zip in zip64 form, as an export past 4 GB is written",
  readsEcgs("export64.zip")
);

test("sample offsets reconstruct an entire ECG in order", async () => {
  const { result } = await run(
    () =>
      Effect.gen(function* reading() {
        const samples: number[] = [];
        const input = {
          bucket: BUCKET,
          ecg: "ecg_2024-03-10.csv",
          key: "export.zip",
          limit: 3000,
        };
        let page = yield* call(getEcg, input);
        samples.push(...page.voltages);
        while (page.next_offset !== undefined) {
          assert.equal(page.next_offset, samples.length);
          assert.equal(page.voltages.length, input.limit);
          page = yield* call(getEcg, { ...input, offset: page.next_offset });
          samples.push(...page.voltages);
        }
        return samples;
      }),
    { objects }
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, voltages);
});

test("ECGs are listed a page at a time, by name, with next_offset", async () => {
  const { result } = await run(
    () =>
      Effect.all([
        call(listEcgs, { bucket: BUCKET, key: "export.zip", limit: 1 }),
        call(listEcgs, {
          bucket: BUCKET,
          key: "export.zip",
          limit: 1,
          offset: 1,
        }),
      ]),
    { objects }
  );
  assert.ok(result._tag === "Success", String(result));
  const [first, second] = result.success;
  assert.deepEqual(first.ecgs, listed.slice(0, 1));
  assert.equal(first.next_offset, 1);
  assert.deepEqual(second.ecgs, listed.slice(1));
  assert.equal(second.next_offset, undefined);
});

test("a directory past MAX_DIRECTORY fails with ExportUnreadable before it is read", async () => {
  const { ranges, result } = await run(
    () => Effect.flip(call(listEcgs, { bucket: BUCKET, key: "crowded.zip" })),
    { objects }
  );
  assert.ok(result._tag === "Success", String(result));
  assert.ok(result.success instanceof ExportUnreadable);
  assert.match(result.success.reason, new RegExp(`${MAX_DIRECTORY}`, "u"));
  // Only the end of the zip was read, never the directory.
  assert.ok(ranges.every((range) => range.length < 128 * 1024));
});

test("an ECG the export does not hold, an export that is not a zip, and a missing object fail plainly", async () => {
  const { result } = await run(
    () =>
      Effect.all([
        Effect.flip(
          call(getEcg, {
            bucket: BUCKET,
            ecg: "ecg_1999-01-01.csv",
            key: "export.zip",
          })
        ),
        Effect.flip(call(listEcgs, { bucket: BUCKET, key: "export.xml" })),
        Effect.flip(call(listEcgs, { bucket: BUCKET, key: "missing.zip" })),
      ]),
    { objects }
  );
  assert.ok(result._tag === "Success", String(result));
  const [missingEcg, notZip, missing] = result.success;
  assert.ok(missingEcg instanceof NoSuchEcg);
  assert.ok(notZip instanceof ExportUnreadable);
  assert.match(notZip.reason, /not a zip/u);
  assert.ok(missing instanceof ExportUnreadable);
  assert.match(missing.reason, /No object/u);
});

test("every part another route reaches refuses, saying where, and reads nothing", async () => {
  const request = { bucket: BUCKET, key: "export.zip" };
  const { ranges, result } = await run(
    () =>
      Effect.all([
        Effect.flip(call(listWorkoutRoutes, request)),
        Effect.flip(call(listClinicalRecords, request)),
        Effect.flip(call(listNestedRecords, request)),
      ]),
    { objects }
  );
  assert.ok(result._tag === "Success", String(result));
  const notOffered = result.success;
  // Every refusal recorded is served, and none twice.
  assert.equal(NOT_OFFERED.size, notOffered.length);
  for (const failure of notOffered) {
    assert.ok(failure instanceof NotOffered, String(failure));
    assert.equal(failure.provider, "apple-health");
    assert.ok(failure.route.length > 10);
    assert.match(
      failure.message,
      /^apple-health does not offer .+ It needs .+\.$/u
    );
  }
  assert.deepEqual(ranges, []);
});
