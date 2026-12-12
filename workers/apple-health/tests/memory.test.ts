// What an import holds at its peak, measured: records waiting for health::ingest never pass
// batch_size, however far one piece of the zip inflates, and sleep held to the end stays within
// what limits.ts says at its cap, through the nights leaving one at a time.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Stream } from "effect";
import { strToU8, zipSync } from "fflate";

import { MAX_SLEEP_SPANS } from "../src/limits.ts";
import { Translator } from "../src/records.ts";
import { Run } from "../src/run.ts";
import { CHUNK } from "../src/source.ts";
import { run } from "./harness.ts";
import { held, MIB } from "./peak.ts";

const STEPS = "HKQuantityTypeIdentifierStepCount";
const RECORDS = 300_000;
// Every record alike but its value, so the zip inflates hundreds of times over and one 2 MiB
// range holds all of them.
const xml = strToU8(
  `<HealthData>\n${Array.from(
    { length: RECORDS },
    (_, index) =>
      `<Record type="${STEPS}" sourceName="W" unit="count" startDate="2024-03-10 08:00:00 -0600" endDate="2024-03-10 08:10:00 -0600" value="${index % 10}"/>\n`
  ).join("")}</HealthData>\n`
);
const zipped = zipSync({ "export.xml": xml }, { level: 9 });

await test("records waiting for health::ingest never pass batch_size, even when one range inflates to 300,000 of them", async () => {
  assert.ok(zipped.byteLength < CHUNK, "one range holds the whole zip");
  assert.ok(xml.byteLength / zipped.byteLength > 100);
  const importing = new Run("peak", { keyHash: "k", size: zipped.byteLength });
  const { kept, result } = await run(
    () =>
      importing.read(
        { bytes: Stream.make(zipped) },
        {
          batchSize: 2000,
          maxRecords: 20_000_000,
          maxXmlBytes: 1024 * MIB,
          retryBase: "1 millis",
          skipTypes: new Set(),
          sleepGapMinutes: 120,
          timeZone: undefined,
        },
        Effect.void
      ),
    { objects: new Map() }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(kept.flat().length, RECORDS);
  assert.ok(importing.peakPending <= 2000, `peak ${importing.peakPending}`);
  assert.ok(importing.peakPending >= 1999);
  assert.ok(kept.every((batch) => batch.length <= 2000));
});

/** A date as Apple writes it, in Chicago's winter offset. */
const written = (ms: number) =>
  `${new Date(ms - 6 * 3_600_000).toISOString().slice(0, 19).replace("T", " ")} -0600`;

await test("sleep at its cap of spans holds under 64 MiB, and leaves night by night without growing past it", () => {
  const sources = ["Test Watch", "Test Phone"];
  let emitted = 0;
  const translator = new Translator(
    { skipTypes: new Set(), sleepGapMinutes: 120, timeZone: undefined },
    () => {
      emitted += 1;
    }
  );
  const before = held();
  const start = Date.UTC(2014, 0, 1);
  // Forty spans a night of ten minutes, a night a day, from two sources, newest first.
  for (let index = MAX_SLEEP_SPANS - 1; index >= 0; index -= 1) {
    const night = Math.floor(index / 80);
    const at = start + night * 86_400_000 + (index % 40) * 600_000;
    translator.record(
      {
        endDate: written(at + 600_000),
        sourceName: sources[Math.floor(index / 40) % 2] ?? "",
        startDate: written(at),
        type: "HKCategoryTypeIdentifierSleepAnalysis",
        value: "HKCategoryValueSleepAnalysisAsleepCore",
      },
      "America/Chicago"
    );
  }
  const holding = held() - before;
  let peak = holding;
  let steps = 0;
  const nights = translator.finish();
  while (nights.next().done !== true) {
    steps += 1;
    if (steps % 1000 === 0) {
      peak = Math.max(peak, held() - before);
    }
  }
  assert.equal(emitted, MAX_SLEEP_SPANS / 40);
  assert.ok(holding < 64 * MIB, `held ${Math.round(holding / MIB)} MiB`);
  assert.ok(peak < 64 * MIB, `peak ${Math.round(peak / MIB)} MiB`);
  process.stdout.write(
    `# sleep at ${MAX_SLEEP_SPANS} spans: held ${(holding / MIB).toFixed(1)} MiB, peak ${(peak / MIB).toFixed(1)} MiB\n`
  );
});
