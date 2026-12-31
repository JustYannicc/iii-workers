import assert from "node:assert/strict";

import { Effect, Exit, Layer, Scope } from "effect";
import { TestClock } from "effect/testing";
import type { IIIWorker } from "iii-effect";
import { onTestFinished, test } from "vitest";

import type { Item } from "../src/contracts.ts";
import { rememberTranscript } from "../src/enrichment.ts";
import { admission, settings } from "../src/settings.ts";
import { save } from "../src/store.ts";
import { fillTitles } from "../src/title-worker.ts";
import { storageServer, storeWorld } from "./store-stand-ins.ts";

const id = "a663f77c-e6e2-4c33-8e19-a11b82168c99";
const note: Item = {
  audio: "",
  createdAt: 1,
  id,
  source: "mac",
  text: "Plan the Alpine route for the long weekend in June",
};

const pass = (model: string, titleOlderNotes = false) =>
  fillTitles.pipe(
    Effect.provide(
      settings.of({
        transcribeNewRecordings: false,
        maxStoredMib: 65_536,
        titleModel: model,
        cleanupInstructions: "",
        cleanupModel: "",
        titleOlderNotes,
      })
    )
  );

test("setting changes reset an outage delay once per rolling hour per note", async () => {
  const storage = await storageServer();
  onTestFinished(storage.close);
  const world = storeWorld(storage.base, storage.objects, "A useful title");
  const scope = Effect.runSync(Scope.make());
  onTestFinished(async () => {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  });
  const worker = await Effect.runPromise(
    Layer.buildWithScope(Layer.merge(world.layer, TestClock.layer()), scope)
  );
  const run = async <A, E>(job: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(job.pipe(Effect.provide(worker)));
  await run(
    save(note, undefined).pipe(
      Effect.provide(
        admission.pipe(
          Layer.provide(
            settings.of({
              transcribeNewRecordings: false,
              maxStoredMib: 65_536,
              titleModel: "model-a",
              cleanupInstructions: "",
              cleanupModel: "",
              titleOlderNotes: false,
            })
          )
        )
      )
    )
  );
  world.stop.failed = {
    content: [],
    error_details: null,
    error_kind: "transient",
    error_message: "away",
    stop_reason: "error",
  };

  await run(pass("model-a"));
  const initial = world.records.get(id);
  assert.ok(initial);
  assert.equal(initial.titleFailures, 1);
  assert.equal(initial.titleRetryKey, JSON.stringify(["model-a", false]));
  assert.equal(initial.titleSettingsResetAt, undefined);

  await run(pass("model-b"));
  const reset = world.records.get(id);
  assert.ok(reset);
  assert.equal(reset.titleSettingsResetAt, 0);
  assert.equal(reset.titleFailures, 1);
  assert.equal(reset.titleRetryKey, JSON.stringify(["model-b", false]));
  assert.equal(
    world.sent.filter((call) => call.functionId === "router::complete").length,
    2
  );

  await run(TestClock.adjust("15 minutes"));
  await run(pass("model-c"));
  assert.equal(world.records.get(id)?.titleFailures, 2);
  await run(TestClock.adjust("30 minutes"));
  await run(pass("model-c"));
  assert.equal(world.records.get(id)?.titleFailures, 3);
  assert.equal(
    world.sent.filter((call) => call.functionId === "router::complete").length,
    4
  );

  await run(TestClock.adjust("14 minutes"));
  await run(pass("model-d"));
  assert.equal(
    world.sent.filter((call) => call.functionId === "router::complete").length,
    4
  );

  await run(TestClock.adjust("1 minute"));
  await run(pass("model-d"));
  const secondReset = world.records.get(id);
  assert.ok(secondReset);
  assert.equal(secondReset.titleSettingsResetAt, 60 * 60_000);
  assert.equal(secondReset.titleFailures, 1);
  assert.equal(
    world.sent.filter((call) => call.functionId === "router::complete").length,
    5
  );

  await run(pass("model-e"));
  assert.equal(
    world.sent.filter((call) => call.functionId === "router::complete").length,
    5
  );
});

test("settings changes never reset the two invalid-answer attempts", async () => {
  const storage = await storageServer();
  onTestFinished(storage.close);
  const world = storeWorld(storage.base, storage.objects, "<invalid>");
  const run = async <A, E>(job: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(job.pipe(Effect.provide(world.layer)));
  await run(
    save(note, undefined).pipe(
      Effect.provide(
        admission.pipe(
          Layer.provide(
            settings.of({
              transcribeNewRecordings: false,
              maxStoredMib: 65_536,
              titleModel: "model-a",
              cleanupInstructions: "",
              cleanupModel: "",
              titleOlderNotes: false,
            })
          )
        )
      )
    )
  );

  await run(pass("model-a"));
  await run(pass("model-b"));
  await run(pass("model-c"));

  assert.equal(world.records.get(id)?.titleAttempts, 2);
  assert.equal(world.records.get(id)?.titleSettingsResetAt, undefined);
  assert.equal(
    world.sent.filter((call) => call.functionId === "router::complete").length,
    2
  );
});

test("a transcript starts a fresh attempt budget while retaining the hourly reset time", async () => {
  const storage = await storageServer();
  onTestFinished(storage.close);
  const world = storeWorld(storage.base, storage.objects);
  const run = async <A, E>(job: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(job.pipe(Effect.provide(world.layer)));
  const voice: Item = { ...note, audio: "wav" };
  await run(save(voice, new Uint8Array([1])));
  const before = world.records.get(id);
  assert.ok(before);
  world.records.set(id, {
    ...before,
    titleAttempts: 1,
    titleFailures: 2,
    titleRetryAt: 500_000,
    titleRetryKey: "model-a",
    titleSettingsResetAt: 400_000,
  });

  await run(rememberTranscript(id, "A useful transcript"));

  const updated = world.records.get(id);
  assert.ok(updated);
  assert.equal(updated.titleAttempts, undefined);
  assert.equal(updated.titleFailures, undefined);
  assert.equal(updated.titleRetryAt, undefined);
  assert.equal(updated.titleRetryKey, undefined);
  assert.equal(updated.titleSettingsResetAt, 400_000);
  assert.ok(updated.transcript);
});
