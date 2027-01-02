// Text marked in another app is somebody else's. Whatever model is switched on, it stays here.
import assert from "node:assert/strict";

import { Effect, Exit, Layer, Scope } from "effect";
import { TestClock } from "effect/testing";
import { implement, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { fillCleanups } from "../src/cleanup-worker.ts";
import { dictionary } from "../src/cleanup.ts";
import { rememberTranscript } from "../src/enrichment.ts";
import { savePolicy, settings } from "../src/settings.ts";
import { detail, save } from "../src/store.ts";
import { fillTitles } from "../src/title-worker.ts";
import { storageServer, storeWorld } from "./store-stand-ins.ts";

const SPOKEN = "12345678-aaaa-4321-8000-000000000000";
const MARKED = "12345678-aaaa-4321-8000-000000000001";
const QUOTE = "Cabins open for booking on the twelfth of January.";
const TYPED = "Ask the others which weekend in March would suit them best";
const HEARD = "um we could take the night train there and back";

const everything = settings.of({
  cleanupInstructions: "",
  cleanupModel: "test",
  maxStoredMib: 1,
  generateTitles: true,
  titleOlderNotes: true,
  transcribeNewRecordings: false,
});

test("neither the title nor the clean-up model is ever sent marked text", async () => {
  const storage = await storageServer();
  onTestFinished(storage.close);
  const world = storeWorld(
    storage.base,
    storage.objects,
    () => "A weekend in March",
    () => HEARD
  );
  const scope = Effect.runSync(Scope.make());
  onTestFinished(async () => {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  });
  const context = await Effect.runPromise(
    Layer.buildWithScope(
      Layer.merge(
        serve(
          implement(dictionary, () => Effect.succeed({ entries: [] }))
        ).pipe(Layer.provideMerge(world.layer)),
        TestClock.layer()
      ),
      scope
    )
  );
  const run = async <A, E>(job: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(
      job.pipe(
        Effect.provideService(
          savePolicy,
          Effect.succeed({
            cleanTranscripts: true,
            maxBytes: 1_000_000,
            titleEnabledAtSave: true,
            transcribeNewRecordings: false,
          })
        ),
        Effect.provide(context)
      )
    );
  const item = { createdAt: 1, quote: QUOTE, source: "mac" } as const;
  await run(
    save(
      { ...item, audio: "wav", id: SPOKEN, text: TYPED },
      new Uint8Array([1, 2])
    )
  );
  await run(save({ ...item, audio: "", id: MARKED, text: "" }, undefined));
  await run(rememberTranscript(SPOKEN, HEARD));
  await run(fillCleanups.pipe(Effect.provide(everything)));
  await run(fillTitles.pipe(Effect.provide(everything)));

  // Both were asked, and about the person's own words.
  const sentTo = (functionId: string) =>
    world.sent
      .filter((call) => call.functionId === functionId)
      .map(({ payload }) => JSON.stringify(payload))
      .join("\n");
  assert.ok(sentTo("router::complete").includes("night train"));
  assert.ok(sentTo("router::title").includes("weekend in March"));
  // Nothing that went to the router in any way holds the marked text.
  const said = world.sent
    .filter((call) => call.functionId.startsWith("router::"))
    .map(({ payload }) => JSON.stringify(payload))
    .join("\n");
  for (const word of ["Cabins", "booking", "twelfth"]) {
    assert.ok(!said.includes(word), word);
  }
  const marked = await run(detail(MARKED));
  assert.equal(marked.title, "Marked text");
  assert.equal(marked.quote, QUOTE);
});
