// Small files that once grew the worker's memory with their size, each built as it was found: the
// import or the read stops with its own failure, or goes on, and what it holds is measured.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect } from "effect";
import { constVoid } from "effect/Function";
import { strToU8, zipSync } from "fflate";
import { call } from "iii-effect";

import { Collector } from "../src/collect.ts";
import { ExportUnreadable, listAudiograms } from "../src/contracts.ts";
import { ImportElements } from "../src/elements.ts";
import {
  MAX_ATTRIBUTE,
  MAX_SLEEP_SOURCES,
  MAX_WORKOUT_STATISTICS,
  MAX_XML_FILES,
} from "../src/limits.ts";
import { Translator } from "../src/records.ts";
import { CHUNK } from "../src/source.ts";
import { BUCKET, bucket, importAndWait, run } from "./harness.ts";
import { MIB, readHolding, zipOf } from "./peak.ts";

const STEPS = "HKQuantityTypeIdentifierStepCount";
const DATES =
  'startDate="2024-03-10 08:00:00 -0600" endDate="2024-03-10 08:10:00 -0600"';

/**
 * An export's XML in parts: the root, `count` of `make(index)`, and the root's close.
 *
 * @yields {string} The next part.
 */
const body = function* body(
  count: number,
  make: (index: number) => string
): Generator<string> {
  yield "<HealthData>\n";
  for (let index = 0; index < count; index += 1) {
    yield make(index);
  }
  yield "</HealthData>\n";
};

/** An import's elements into a translator that hands nothing on. */
const importing = () =>
  new ImportElements(
    new Translator(
      { skipTypes: new Set(), sleepGapMinutes: 120, timeZone: undefined },
      constVoid
    ),
    50_000_000
  );

// A processing instruction whose target is 64 MiB, in a zip of about 64 KiB.
const piTarget = zipOf(
  (function* target() {
    yield "<HealthData>\n<?";
    for (let mib = 0; mib < 64; mib += 1) {
      yield "a".repeat(MIB);
    }
  })()
);
// 20 records whose source's name is 1 MiB each.
const longSources = zipOf(
  body(
    20,
    (index) =>
      `<Record type="${STEPS}" sourceName="${index}${"x".repeat(MIB)}" unit="count" ${DATES} value="1"/>\n`
  )
);
// 10,000 records, each from its own source with a name just under the cap.
const SOURCES = 10_000;
const manySources = zipOf(
  body(
    SOURCES,
    (index) =>
      `<Record type="${STEPS}" sourceName="${index}${"x".repeat(MAX_ATTRIBUTE - 10)}" unit="count" ${DATES} value="1"/>\n`
  )
);
// One workout with 200,000 WorkoutStatistics, each of its own type.
const STATISTICS = 200_000;
const workoutStatistics = zipOf(
  (function* workout() {
    yield `<HealthData>\n<Workout workoutActivityType="HKWorkoutActivityTypeRunning" sourceName="W" ${DATES}>\n`;
    for (let index = 0; index < STATISTICS; index += 1) {
      yield `<WorkoutStatistics type="T${index}" ${DATES} sum="1" unit="count"/>\n`;
    }
    yield "</Workout>\n</HealthData>\n";
  })()
);
// 30,000 sleep spans, each from a source of its own.
const sleepSources = zipOf(
  body(
    30_000,
    (index) =>
      `<Record type="HKCategoryTypeIdentifierSleepAnalysis" sourceName="S${index}" ${DATES} value="HKCategoryValueSleepAnalysisAsleepCore"/>\n`
  )
);
// 50,000 empty XML files, each of which might have been the export.
const emptyFiles = zipSync(
  Object.fromEntries(
    Array.from({ length: 50_000 }, (_, index) => [
      `e${index}.xml`,
      new Uint8Array(0),
    ])
  )
);
// An audiogram of 20 points, each with a 1 MiB attribute.
const longPoints = zipOf(
  (function* audiogram() {
    yield `<HealthData>\n<Audiogram sourceName="H" ${DATES}>\n`;
    for (let index = 0; index < 20; index += 1) {
      yield `<SensitivityPoint frequencyValue="${index}${"9".repeat(MIB)}"/>\n`;
    }
    yield "</Audiogram>\n</HealthData>\n";
  })()
);
/** An audiogram of `points` points of 16 attributes of 4,000 characters: 64,000 a point. */
const wideAudiogram = (points: number) =>
  `<Audiogram sourceName="H" ${DATES}>\n${`<SensitivityPoint ${Array.from(
    { length: 16 },
    (_, index) => `a${index}="${"9".repeat(4000)}"`
  ).join(" ")}/>\n`.repeat(points)}</Audiogram>\n`;
// An audiogram of 1,000 points: 64 million characters.
const wideAudiograms = zipOf(body(1, () => wideAudiogram(1000)));
// Three audiograms of 25 points: 1.6 million characters each, two to a page.
const pageAudiograms = zipOf(body(3, () => wideAudiogram(25)));

/** An export of one step record of `value`. */
const oneRecord = (value: string) =>
  strToU8(
    `<HealthData>\n<Record type="${STEPS}" sourceName="W" unit="count" ${DATES} value="${value}"/>\n</HealthData>\n`
  );
// Two exports in one zip: only the first is the export.
const twoExports = zipSync({
  "a/export.xml": oneRecord("120"),
  "b/export.xml": oneRecord("999"),
});

const objects = bucket({
  "audiograms-page.zip": pageAudiograms,
  "audiograms-wide.zip": wideAudiograms,
  "empty-files.zip": emptyFiles,
  "long-points.zip": longPoints,
  "long-sources.zip": longSources,
  "many-sources.zip": manySources,
  "pi-target.zip": piTarget,
  "sleep-sources.zip": sleepSources,
  "two-exports.zip": twoExports,
  "workout-statistics.zip": workoutStatistics,
});

const report = (name: string, peak: number) => {
  process.stdout.write(`# ${name}: peak ${(peak / MIB).toFixed(1)} MiB\n`);
};

await test("a processing instruction's target past the cap fails with attribute_too_large, holding no more than the cap", async () => {
  const { result } = await run(() => importAndWait("pi-target.zip"), {
    objects,
  });
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.failure, "attribute_too_large");
  const { peak, stopped } = readHolding(piTarget, importing, 1);
  assert.ok(stopped instanceof Error);
  assert.match(stopped.message, /processing instruction/u);
  report("a 64 MiB processing instruction's target", peak);
  // What one piece of the zip inflates to waits as text (limits.ts, ZIP_PIECE): 16.5 MiB at most.
  assert.ok(peak < 24 * MIB, `peak ${peak}`);
});

await test("a source's name past the cap fails with attribute_too_large before its record is read", async () => {
  const { result } = await run(() => importAndWait("long-sources.zip"), {
    objects,
  });
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.failure, "attribute_too_large");
  assert.equal(result.success.records_seen, 0);
});

await test("ten thousand sources with names just under the cap keep their names, not the XML they came in", async () => {
  // First, before an import fills the origins every import shares: 10,000 origins of 200
  // characters each are a few MiB; the XML they came in is 40 MiB.
  const { peak, stopped } = readHolding(manySources, importing, 50);
  assert.equal(stopped, undefined);
  report("10,000 sources of 4,086 characters", peak);
  assert.ok(peak < 16 * MIB, `peak ${peak}`);
  const { kept, result } = await run(() => importAndWait("many-sources.zip"), {
    objects,
  });
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.status, "done", result.success.reason);
  assert.equal(kept.flat().length, SOURCES);
});

await test("a workout keeps the statistics of 256 types and counts the rest as left, however many it holds", async () => {
  const { kept, result } = await run(
    () => importAndWait("workout-statistics.zip"),
    { objects }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const progress = result.success;
  assert.equal(progress.status, "done", progress.reason);
  assert.equal(kept.flat().length, 1);
  assert.equal(
    progress.ignored_by_element["Workout/WorkoutStatistics"],
    STATISTICS - MAX_WORKOUT_STATISTICS
  );
  const { peak, stopped } = readHolding(workoutStatistics, importing, 200);
  assert.equal(stopped, undefined);
  report("a workout of 200,000 statistics", peak);
  assert.ok(peak < 8 * MIB, `peak ${peak}`);
});

await test("sleep from more sources than the cap fails with sleep_too_large as the next source starts", async () => {
  const { result } = await run(() => importAndWait("sleep-sources.zip"), {
    objects,
  });
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.failure, "sleep_too_large");
  assert.equal(result.success.records_seen, MAX_SLEEP_SOURCES + 1);
  const { peak, stopped } = readHolding(sleepSources, importing, 10);
  assert.ok(stopped instanceof Error);
  report("sleep from 1,001 sources", peak);
  assert.ok(peak < 8 * MIB, `peak ${peak}`);
});

await test("a zip with more XML files than the cap fails with too_many_xml_files in the first range it reads", async () => {
  assert.ok(emptyFiles.byteLength > 2 * CHUNK);
  const { result } = await run(() => importAndWait("empty-files.zip"), {
    objects,
  });
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.failure, "too_many_xml_files");
  assert.match(
    result.success.reason ?? "",
    new RegExp(`${MAX_XML_FILES}`, "u")
  );
  assert.ok(result.success.bytes_read <= CHUNK, `${result.success.bytes_read}`);
});

await test("a read of points past the attribute cap fails with ExportUnreadable", async () => {
  const { result } = await run(
    () =>
      Effect.flip(
        call(listAudiograms, { bucket: BUCKET, key: "long-points.zip" })
      ),
    { objects }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.ok(result.success instanceof ExportUnreadable);
  assert.match(result.success.reason, /4096 characters/u);
});

await test("one element larger than a page fails with ExportUnreadable, and what the read held stays near the page's size", async () => {
  const { result } = await run(
    () =>
      Effect.flip(
        call(listAudiograms, { bucket: BUCKET, key: "audiograms-wide.zip" })
      ),
    { objects }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.ok(result.success instanceof ExportUnreadable);
  assert.match(result.success.reason, /more than a page answers/u);
  const { peak, stopped } = readHolding(
    wideAudiograms,
    () =>
      new Collector({
        limit: 200,
        names: new Set(["Audiogram"]),
        needsInside: false,
        offset: 0,
        wanted: () => true,
      }),
    5
  );
  assert.ok(stopped instanceof Error);
  report("an audiogram of 64 million characters", peak);
  // The page's 4 million characters, beside what one piece of the zip inflates to.
  assert.ok(peak < 24 * MIB, `peak ${peak}`);
});

await test("a page ends early at its characters, and next_offset reads on from there", async () => {
  const { result } = await run(
    () =>
      Effect.all([
        call(listAudiograms, { bucket: BUCKET, key: "audiograms-page.zip" }),
        call(listAudiograms, {
          bucket: BUCKET,
          key: "audiograms-page.zip",
          offset: 2,
        }),
      ]),
    { objects }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const [first, rest] = result.success;
  assert.equal(first.audiograms.length, 2);
  assert.equal(first.next_offset, 2);
  assert.equal(rest.audiograms.length, 1);
  assert.equal(rest.next_offset, undefined);
});

await test("of two exports in one zip, only the first is read", async () => {
  const { records, result } = await run(
    () => importAndWait("two-exports.zip"),
    {
      objects,
    }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.status, "done", result.success.reason);
  assert.equal(result.success.records_seen, 1);
  assert.deepEqual(
    records.map((record) => ("value" in record ? record.value : undefined)),
    [120]
  );
});
