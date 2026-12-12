// The import's caps: each stops the import with its own failure, before the file is read through.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect } from "effect";
import { strToU8, zipSync } from "fflate";

import {
  MAX_ATTRIBUTE,
  MAX_ATTRIBUTES,
  MAX_NIGHT_SPANS,
  MAX_SLEEP_SPANS,
  MAX_TEXT,
} from "../src/limits.ts";
import { Translator } from "../src/records.ts";
import { bucket, importAndWait, run } from "./harness.ts";

const STEPS = "HKQuantityTypeIdentifierStepCount";
const record = (value: string) =>
  `<Record type="${STEPS}" sourceName="Test Watch" unit="count" startDate="2024-03-10 08:00:00 -0600" endDate="2024-03-10 08:10:00 -0600" value="${value}"/>`;
const document = (body: string, doctype = "") =>
  `<?xml version="1.0" encoding="UTF-8"?>\n${doctype}<HealthData locale="en_US">\n <ExportDate value="2026-12-01 10:00:00 -0600"/>\n ${record("120")}\n${body}</HealthData>\n`;

// A zip bomb: 96 MiB of XML, every record the same, compressed hundreds of times over.
const RECORDS = 1_000_000;
const bombXml = strToU8(document(`${record("1")}\n`.repeat(RECORDS)));
const bomb = zipSync(
  { "apple_health_export/export.xml": bombXml },
  { level: 9 }
);

// Elements nested three million deep: 9 KiB zipped.
const deep = zipSync(
  { "export.xml": strToU8(`<HealthData>${"<a>".repeat(3_000_000)}`) },
  { level: 9 }
);
const attributes = (count: number) =>
  Array.from({ length: count }, (_, index) => `a${index}=""`).join(" ");

const objects = bucket({
  "attribute.xml": strToU8(
    document(` ${record("1".repeat(MAX_ATTRIBUTE + 10))}\n ${record("130")}\n`)
  ),
  "bomb.zip": bomb,
  "deep.zip": deep,
  "many-attributes.xml": strToU8(
    document(
      ` <Record ${attributes(MAX_ATTRIBUTES + 1)}/>\n ${record("130")}\n`
    )
  ),
  "million-attributes.zip": zipSync(
    {
      "export.xml": strToU8(document(` <Record ${attributes(1_000_000)}/>\n`)),
    },
    { level: 9 }
  ),
  "two.xml": strToU8(document(` ${record("130")}\n`)),
  "entity.xml": strToU8(
    document(
      ` <Record type="&lol;" unit="count" startDate="2024-03-10 08:00:00 -0600" endDate="2024-03-10 08:10:00 -0600" value="1"/>\n`,
      '<!DOCTYPE HealthData [\n<!-- HealthKit Export Version: 17 -->\n<!ENTITY lol "lollollollollol">\n]>\n'
    )
  ),
  "entity-in-comment.xml": strToU8(
    document("", '<!DOCTYPE HealthData [\n<!-- <!ENTITY lol "lol"> -->\n]>\n')
  ),
  "text.xml": strToU8(
    document(` ${"x".repeat(MAX_TEXT + 10)}\n ${record("130")}\n`)
  ),
});

await test("a zip bomb stops at max_xml_mib, before its XML is inflated whole", async () => {
  assert.ok(
    bombXml.byteLength / bomb.byteLength > 100,
    `the bomb inflates ${Math.round(bombXml.byteLength / bomb.byteLength)} times`
  );
  const { kept, result } = await run(() => importAndWait("bomb.zip"), {
    objects,
    settings: { max_xml_mib: 8 },
  });
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const progress = result.success;
  assert.equal(progress.status, "failed");
  assert.equal(progress.failure, "inflated_too_large");
  assert.match(progress.reason ?? "", /max_xml_mib/u);
  assert.ok(progress.xml_bytes > 8 * 1024 * 1024);
  assert.ok(
    progress.xml_bytes < bombXml.byteLength / 2,
    `read ${progress.xml_bytes} of ${bombXml.byteLength}`
  );
  assert.ok(progress.records_seen < RECORDS / 2);
  // Nothing past the cap was handed in.
  assert.ok(kept.flat().length <= progress.records_seen);
});

await test("elements nested past the cap fail the import with too_deep, before the rest is read", async () => {
  assert.ok(deep.byteLength < 16 * 1024, `${deep.byteLength} bytes zipped`);
  const { kept, result } = await run(() => importAndWait("deep.zip"), {
    objects,
  });
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.status, "failed");
  assert.equal(result.success.failure, "too_deep");
  assert.equal(result.success.records_seen, 0);
  assert.equal(kept.length, 0);
});

await test("an element with more attributes than the cap fails the import with too_many_attributes, however long its tag", async () => {
  const { result } = await run(
    () =>
      Effect.all([
        importAndWait("many-attributes.xml"),
        importAndWait("million-attributes.zip"),
      ]),
    { objects }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const [some, million] = result.success;
  for (const progress of [some, million]) {
    assert.equal(progress.status, "failed");
    assert.equal(progress.failure, "too_many_attributes");
    assert.equal(progress.records_seen, 1);
  }
  // Stopped within the first pieces of a tag of 1 million attributes.
  assert.ok(million.xml_bytes > 0);
});

await test("more records than max_records fails the import with too_many_records", async () => {
  const { kept, result } = await run(() => importAndWait("two.xml"), {
    objects,
    settings: { max_records: 1 },
  });
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.status, "failed");
  assert.equal(result.success.failure, "too_many_records");
  assert.match(result.success.reason ?? "", /max_records/u);
  assert.ok(kept.flat().length <= 1);
});

await test("a text node longer than the cap fails the import with text_too_large", async () => {
  const { result } = await run(() => importAndWait("text.xml"), { objects });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.status, "failed");
  assert.equal(result.success.failure, "text_too_large");
  // The record after it was never read.
  assert.equal(result.success.records_seen, 1);
});

await test("an attribute value longer than the cap fails the import with attribute_too_large", async () => {
  const { result } = await run(() => importAndWait("attribute.xml"), {
    objects,
  });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.status, "failed");
  assert.equal(result.success.failure, "attribute_too_large");
  assert.equal(result.success.records_seen, 1);
});

await test("an entity declared in the DOCTYPE fails the import before any record; one in a comment does not", async () => {
  const { kept, result } = await run(() => importAndWait("entity.xml"), {
    objects,
  });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.status, "failed");
  assert.equal(result.success.failure, "entity_declared");
  assert.equal(result.success.records_seen, 0);
  assert.equal(kept.length, 0);

  const { result: commented } = await run(
    () => importAndWait("entity-in-comment.xml"),
    { objects }
  );
  assert.ok(commented._tag === "Success");
  assert.equal(commented.success.status, "done", commented.success.reason);
  assert.equal(commented.success.records_sent, 1);
});

/** A date as Apple writes it, in Chicago's winter offset. */
const written = (ms: number) =>
  `${new Date(ms - 6 * 3_600_000).toISOString().slice(0, 19).replace("T", " ")} -0600`;

await test("sleep spans are held up to the cap, a decade of two staging sources is a third of it, and one more fails with sleep_too_large", () => {
  // A Watch that records stages writes a few dozen spans a night.
  const decade = 10 * 365 * 40 * 2;
  assert.ok(MAX_SLEEP_SPANS >= 3 * decade, `cap ${MAX_SLEEP_SPANS}`);

  const emitted: unknown[] = [];
  const translator = new Translator(
    { skipTypes: new Set(), sleepGapMinutes: 120, timeZone: undefined },
    (kept) => {
      emitted.push(kept);
    }
  );
  const start = Date.UTC(2014, 0, 1);
  const span = (index: number) => {
    const at = start + index * 15 * 60_000;
    translator.record(
      {
        endDate: written(at + 10 * 60_000),
        sourceName: "Test Watch",
        startDate: written(at),
        type: "HKCategoryTypeIdentifierSleepAnalysis",
        value: "HKCategoryValueSleepAnalysisAsleepCore",
      },
      "America/Chicago"
    );
  };
  for (let index = 0; index < MAX_SLEEP_SPANS; index += 1) {
    span(index);
  }
  assert.equal(emitted.length, 0, "sleep is held until the end");
  assert.throws(
    () => {
      span(MAX_SLEEP_SPANS);
    },
    { code: "sleep_too_large", name: "LimitExceededError" }
  );
});

await test("one night with more spans than a night has is skipped and counted, and the nights around it are imported", () => {
  const emitted: unknown[] = [];
  const translator = new Translator(
    { skipTypes: new Set(), sleepGapMinutes: 120, timeZone: undefined },
    (kept) => {
      emitted.push(kept);
    }
  );
  const span = (at: number) => {
    translator.record(
      {
        endDate: written(at + 500),
        sourceName: "Test Watch",
        startDate: written(at),
        type: "HKCategoryTypeIdentifierSleepAnalysis",
        value: "HKCategoryValueSleepAnalysisAsleepCore",
      },
      undefined
    );
  };
  const day = 86_400_000;
  const start = Date.UTC(2024, 0, 1);
  span(start - day);
  for (let index = 0; index <= MAX_NIGHT_SPANS; index += 1) {
    span(start + index * 1000);
  }
  span(start + day);
  const nights = [...translator.finish()];
  assert.equal(nights.length, 2);
  assert.equal(emitted.length, 2);
  assert.equal(translator.tally.sleepSessions, 2);
  assert.equal(translator.tally.sleepNightsSkipped, 1);
  assert.equal(
    translator.tally.skippedByType.get("HKCategoryTypeIdentifierSleepAnalysis"),
    MAX_NIGHT_SPANS + 1
  );
});
