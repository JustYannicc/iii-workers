// Stopping an import, the names a file can give types, and what makes two samples one record.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { strToU8 } from "fflate";
import { ingest } from "health/contracts";
import type { HealthRecord } from "health/contracts";
import { call, memoryState, waitFor } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { stateGet, stateSet } from "iii-effect/state";
import { test } from "vitest";

import {
  cancelImport,
  getImport,
  importExport,
  ImportNotRunning,
  listImports,
  NoSuchImport,
  onImportFinished,
} from "../src/contracts.ts";
import { Translator } from "../src/records.ts";
import { exportXml } from "./fixture.ts";
import { BUCKET, bucket, importAndWait, run } from "./harness.ts";

const STEPS = "HKQuantityTypeIdentifierStepCount";
const record = (type: string, value = "1") =>
  `<Record type="${type}" sourceName="Test Watch" unit="count" startDate="2024-03-10 08:00:00 -0600" endDate="2024-03-10 08:10:00 -0600" value="${value}"/>`;
const document = (body: string) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<HealthData locale="en_US">\n${body}\n</HealthData>\n`;

const objects = bucket({
  "export.xml": strToU8(exportXml),
  "names.xml": strToU8(
    document(
      ["constructor", "toString", "__proto__", "hasOwnProperty", STEPS]
        .map((type) => record(type))
        .join("\n")
    )
  ),
});

const StoredCancelled = Schema.Struct({ status: Schema.Literal("cancelled") });

test("a running import can be cancelled: it stops, says cancelled, and lets the next one in", async () => {
  const { promise: held, resolve: release } =
    Promise.withResolvers<undefined>();
  let batches = 0;
  const finished: unknown[] = [];
  assert.equal(onImportFinished.private, true);
  const state = memoryState();
  const { result } = await run(
    () =>
      Effect.gen(function* cancelling() {
        const started = yield* call(importExport, {
          bucket: BUCKET,
          key: "export.xml",
        });
        // The import's answer holds the key; nothing else does.
        assert.equal(started.key, "export.xml");
        yield* waitFor("the first batch to be handed in", () => batches > 0);
        const cancelled = yield* call(cancelImport, {
          import: started.import,
        });
        const again = yield* Effect.flip(
          call(cancelImport, { import: started.import })
        );
        const unknown = yield* Effect.flip(
          call(cancelImport, { import: "nope" })
        );
        const read = yield* call(getImport, { import: started.import });
        release(undefined);
        const next = yield* importAndWait("export.xml");
        const context = yield* Effect.context<IIIWorker>();
        yield* waitFor(
          "the store to say cancelled",
          call(stateGet, { key: started.import, scope: "apple-health" }).pipe(
            Effect.map((value) => Schema.is(StoredCancelled)(value)),
            Effect.orElseSucceed(() => false),
            Effect.provide(context)
          )
        );
        yield* waitFor("both import events", () => finished.length === 2);
        return { again, cancelled, next, read, unknown };
      }),
    {
      intercept: ({ functionId, dispatch, payload }, proceed) => {
        if (functionId === onImportFinished.id) {
          finished.push({ dispatch, payload });
        }
        if (functionId !== ingest.id) {
          return proceed;
        }
        batches += 1;
        return Effect.andThen(
          Effect.promise(async () => {
            await held;
          }),
          proceed
        );
      },
      objects,
      settings: { batch_size: 2 },
      state,
    }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { again, cancelled, next, read, unknown } = result.success;
  assert.deepEqual(
    finished,
    [cancelled, next].map((progress) => ({
      dispatch: "remote",
      payload: {
        event_id: `apple-health:finished:${progress.import}`,
        import: progress.import,
        records_sent: progress.records_sent,
        changed: progress.changed,
        refused: progress.refused,
        status: progress.status,
      },
    }))
  );
  assert.equal(cancelled.status, "cancelled");
  assert.match(cancelled.reason ?? "", /cannot be resumed/u);
  assert.equal(cancelled.failure, undefined);
  assert.equal(read.status, "cancelled");
  assert.ok(again instanceof ImportNotRunning, String(again));
  assert.equal(again.status, "cancelled");
  assert.ok(unknown instanceof NoSuchImport, String(unknown));
  assert.equal(next.status, "done", next.reason);

  // After a restart it still reads cancelled, with its reason.
  const { result: after } = await run(
    () => call(getImport, { import: cancelled.import }),
    { objects, state }
  );
  assert.ok(after._tag === "Success");
  assert.equal(after.success.status, "cancelled");
  assert.match(after.success.reason ?? "", /cannot be resumed/u);
});

test("a type the file calls constructor, toString or __proto__ is counted like any other", async () => {
  const { result } = await run(
    () =>
      Effect.gen(function* names() {
        const done = yield* importAndWait("names.xml");
        const listed = yield* call(listImports, {});
        return { done, listed };
      }),
    { objects }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { done, listed } = result.success;
  assert.equal(done.status, "done", done.reason);
  assert.equal(done.records_sent, 1);
  const skipped = done.skipped_by_type ?? {};
  for (const type of ["constructor", "toString", "hasOwnProperty"]) {
    assert.ok(Object.hasOwn(skipped, type), type);
    assert.equal(skipped[type], 1, type);
  }
  assert.equal(
    Object.values(skipped).reduce((sum, count) => sum + count, 0),
    4
  );
  assert.equal(listed.imports[0]?.status, "done");
});

const device = (address: string, name: string) =>
  `<<HKDevice: ${address}>, name:${name}, manufacturer:Apple Inc., model:Watch, hardware:Watch6,2, software:7.2>`;

test("a sample's key holds its unit and device, and not the device's address in one export", () => {
  const records: HealthRecord[] = [];
  const translator = new Translator(
    { skipTypes: new Set(), sleepGapMinutes: 120, timeZone: undefined },
    (kept) => {
      records.push(kept);
    }
  );
  const sample = (unit: string, deviceText: string) => {
    translator.record(
      {
        device: deviceText,
        endDate: "2024-03-10 08:00:00 -0600",
        sourceName: "Test Scale",
        startDate: "2024-03-10 08:00:00 -0600",
        type: "HKQuantityTypeIdentifierBodyMass",
        unit,
        value: "70",
      },
      undefined
    );
  };
  sample("kg", device("0x282a45810", "Scale A"));
  sample("lb", device("0x282a45810", "Scale A"));
  sample("kg", device("0x282a45810", "Scale B"));
  sample("kg", device("0x19ffe0000", "Scale A"));
  const keys = records.flatMap((kept: HealthRecord) =>
    kept.type === "sample" ? [kept.key] : []
  );
  assert.equal(keys.length, 4);
  assert.notEqual(keys[0], keys[1], "another unit is another sample");
  assert.notEqual(keys[0], keys[2], "another device is another sample");
  assert.equal(keys[0], keys[3], "the same device in another export");
});

test("unreadable progress is counted alongside readable imports", async () => {
  const { result } = await run(
    () =>
      Effect.gen(function* listing() {
        yield* importAndWait("export.xml");
        yield* call(stateSet, {
          scope: "apple-health",
          key: "broken",
          value: {},
        });
        return yield* call(listImports, {});
      }),
    { objects }
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.imports.length, 1);
  assert.equal(result.success.unreadable_imports, 1);
});
