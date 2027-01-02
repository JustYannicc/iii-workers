// What an import writes to iii's state worker, whose own traces may keep it: status, byte and
// record totals and a failure code, never a day, a value, a name or a refusal's words. What only
// memory held is gone after a restart, and a failed import's reason is its code's sentence.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { strToU8, zipSync } from "fflate";
import { call, memoryState, waitFor } from "iii-effect";
import { stateSet } from "iii-effect/state";
import { test } from "vitest";

import { getImport, onImportFinished } from "../src/contracts.ts";
import { REASONS, Stored } from "../src/stored.ts";
import { exportXml, PHONE_NAME, WATCH_NAME } from "./fixture.ts";
import { bucket, importAndWait, run } from "./harness.ts";

const objects = bucket({
  "export.zip": zipSync({
    "apple_health_export/export.xml": strToU8(exportXml),
  }),
  "notes.txt": strToU8("not an export"),
});

/** Every day, value, name and word from the export or the layer's answers that state must not hold. */
const PRIVATE = [
  /\d{4}-\d{2}-\d{2}/u,
  /72\.5|0\.96|590\.252|1313\.89/u,
  new RegExp(`${WATCH_NAME}|${PHONE_NAME}|Apple Watch|iPhone`, "u"),
  /HK[A-Z][A-Za-z]+Identifier/u,
  /The store refused this batch|A refusal the layer gave/u,
  /export\.zip|notes\.txt/u,
  /"(?:steps|weight|heart_rate|workout|sleep)"/u,
];

// A field state must not hold fails the decode.
const decodeWritten = Schema.decodeUnknownSync(
  Schema.Struct({
    key: Schema.String,
    scope: Schema.Literal("apple-health"),
    value: Stored,
  }),
  {
    onExcessProperty: "error",
  }
);

/** Run an import, keeping every value it wrote to state. */
const importKeeping = async (key: string) => {
  const written: unknown[] = [];
  const state = memoryState();
  const outcome = await run(() => importAndWait(key), {
    intercept: ({ functionId, payload }, proceed) => {
      if (functionId === stateSet.id) {
        written.push(payload);
      }
      return proceed;
    },
    objects,
    state,
  });
  return { ...outcome, state, written };
};

const assertNothingPrivate = (written: readonly unknown[]) => {
  assert.ok(written.length > 0, "the import wrote to state");
  for (const payload of written) {
    const { value } = decodeWritten(payload);
    // The import's own clock is the only time state keeps; nothing from the export.
    const { finished, started, ...rest } = value;
    assert.ok(!Number.isNaN(Date.parse(started)), started);
    if (finished !== undefined) {
      assert.ok(Date.parse(started) <= Date.parse(finished), finished);
    }
    const text = JSON.stringify(rest);
    for (const pattern of PRIVATE) {
      assert.doesNotMatch(text, pattern);
    }
  }
};

test("state holds an import's status and totals: no day, value, name, type or refusal", async () => {
  const { result, written } = await importKeeping("export.zip");
  assert.ok(result._tag === "Success");
  const progress = result.success;
  assert.equal(progress.status, "done");
  // The answer still says per kind and per day, from memory.
  assert.equal(progress.by_kind?.steps?.first, "2024-03-10");
  assert.ok((progress.refusals ?? []).length > 0);
  assertNothingPrivate(written);
  const last = decodeWritten(written.at(-1));
  assert.equal(last.value.status, "done");
  assert.equal(last.value.records_sent, progress.records_sent);
  // What it left, by element name, and a hash of where it came from.
  assert.equal(last.value.ignored_by_element.Audiogram, 1);
  assert.equal(last.value.key_hash, progress.key_hash);
});

test("after a restart an import reads from state: totals and the code's reason, nothing from memory", async () => {
  const { result, state, written } = await importKeeping("notes.txt");
  assert.ok(result._tag === "Success");
  assert.equal(result.success.failure, "not_an_export");
  assertNothingPrivate(written);

  const id = result.success.import;
  const { result: again } = await run(() => call(getImport, { import: id }), {
    objects,
    state,
  });
  assert.ok(again._tag === "Success");
  const stored = again.success;
  assert.equal(stored.status, "failed");
  assert.equal(stored.failure, "not_an_export");
  assert.equal(stored.reason, REASONS.not_an_export);
  assert.equal(stored.by_kind, undefined);
  assert.equal(stored.skipped_by_type, undefined);
  assert.equal(stored.refusals, undefined);
  assert.equal(stored.bytes_total, result.success.bytes_total);
});

test("every failure code has a stored reason that quotes nothing", () => {
  for (const [code, reason] of Object.entries(REASONS)) {
    assert.ok(reason.length > 20, code);
    for (const pattern of PRIVATE.slice(0, 3)) {
      assert.doesNotMatch(reason, pattern, code);
    }
  }
});

test("a failed import announces its outcome without the reason or object", async () => {
  const events: unknown[] = [];
  const { result } = await run(
    () =>
      Effect.gen(function* failed() {
        const progress = yield* importAndWait("notes.txt");
        yield* waitFor("the failed import event", () => events.length > 0);
        return progress;
      }),
    {
      intercept: ({ functionId }, proceed) =>
        functionId === onImportFinished.id
          ? proceed.pipe(
              Effect.tap((answer) =>
                Effect.sync(() => {
                  events.push(answer);
                })
              )
            )
          : proceed,
      objects,
    }
  );
  assert.ok(result._tag === "Success");
  const id = result.success.import;
  assert.deepEqual(events, [
    {
      changed: 0,
      event_id: `apple-health:finished:${id}`,
      import: id,
      records_sent: 0,
      refused: 0,
      status: "failed",
    },
  ]);
});
