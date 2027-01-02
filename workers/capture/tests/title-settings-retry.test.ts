import assert from "node:assert/strict";

import { Effect, Layer, Schedule } from "effect";
import { testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { onTestFinished, test } from "vitest";

import type { Item } from "../src/contracts.ts";
import { rememberTranscript } from "../src/enrichment.ts";
import { admission, savePolicy, settings } from "../src/settings.ts";
import { save } from "../src/store.ts";
import { fillTitles } from "../src/title-worker.ts";
import { storageServer, storeWorld } from "./store-stand-ins.ts";
import { titleSettings } from "./title-settings.ts";

const id = "a663f77c-e6e2-4c33-8e19-a11b82168c99";
const note: Item = {
  audio: "",
  createdAt: 1,
  id,
  source: "mac",
  text: "Plan the Alpine route for the long weekend in June",
};

test("a saved titleModel starts with titles off, even with older notes enabled", async () => {
  const stored = {
    titleModel: "model-a",
    titleOlderNotes: true,
    maxStoredMib: 42,
  };
  const worker = testLayer({
    name: "capture",
    intercept: ({ functionId, payload }, proceed) => {
      if (functionId === "configuration::ensure") {
        return Effect.succeed({ action: "preserved" });
      }
      if (functionId === "configuration::get") {
        assert.deepEqual(payload, { id: "capture", raw: true });
        return Effect.succeed({ id: "capture", value: stored });
      }
      return proceed;
    },
  });
  await Effect.runPromise(
    Effect.gen(function* startCapture() {
      // Wait for the saved settings, so the defaults before the first read cannot pass the test.
      yield* settings.loaded.pipe(
        Effect.repeat({
          schedule: Schedule.spaced("1 millis"),
          until: (isLoaded) => isLoaded,
        })
      );
      const value = yield* settings.get;
      assert.equal(value.maxStoredMib, 42);
      assert.equal(value.titleOlderNotes, true);
      assert.equal(value.generateTitles, false);
      assert.ok(!Object.hasOwn(value, "titleModel"));
      const policy = yield* yield* savePolicy;
      assert.equal(policy?.titleEnabledAtSave, false);
      yield* fillTitles;
    }).pipe(
      Effect.provide(
        admission.pipe(
          Layer.provideMerge(settings.layer),
          Layer.provideMerge(worker)
        )
      )
    )
  );
});

test("changing title switches preserves a wait and attempts from an older record", async () => {
  const storage = await storageServer();
  onTestFinished(storage.close);
  const world = storeWorld(
    storage.base,
    storage.objects,
    () => "A useful title"
  );
  const run = async <A, E>(job: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(job.pipe(Effect.provide(world.layer)));
  await run(
    save(note, undefined).pipe(
      Effect.provide(admission.pipe(Layer.provide(titleSettings())))
    )
  );
  const before = world.records.get(id);
  assert.ok(before);
  const waiting = {
    ...before,
    titleAttempts: 1,
    titleFailures: 2,
    titleRetryAt: Date.now() + 60_000,
    titleRetryKey: JSON.stringify(["model-a", false]),
    titleSettingsResetAt: 0,
  };
  world.records.set(id, waiting);
  const pass = fillTitles.pipe(
    Effect.provide(titleSettings({ titleOlderNotes: true }))
  );
  await run(
    fillTitles.pipe(Effect.provide(titleSettings({ generateTitles: false })))
  );
  await run(pass);
  assert.deepEqual(world.records.get(id), waiting);
  assert.ok(!world.sent.some((call) => call.functionId === "router::title"));

  world.records.set(id, { ...waiting, titleRetryAt: 0 });
  await run(pass);
  const titled = world.records.get(id);
  assert.ok(titled?.title);
  assert.equal(titled.titleAttempts, 2);
  assert.equal(titled.titleRetryKey, undefined);
  assert.equal(titled.titleSettingsResetAt, undefined);
});

test("a transcript starts a fresh attempt budget and drops old model retry fields", async () => {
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
  assert.equal(updated.titleSettingsResetAt, undefined);
  assert.ok(updated.transcript);
});
