import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { call, implement, serve } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { transcribe } from "../src/contracts.ts";
import { save } from "../src/store.ts";
import { doctor, transcribeLive, voice } from "../src/transcription.ts";
import { storageServer, storeWorld } from "./store-stand-ins.ts";

test("silence returns empty text and a later transcription can still succeed", async () => {
  const storage = await storageServer();
  onTestFinished(storage.close);
  const world = storeWorld(storage.base, storage.objects);
  let calls = 0;
  const speech = implement(voice, () =>
    Effect.sync(() => {
      calls += 1;
      return { text: calls === 1 ? "" : "A train to Chur" };
    })
  );
  const worker = serve(
    transcribeLive,
    speech,
    implement(doctor, () =>
      Effect.succeed({ stt: { backend: "whisper_cpp", installed: true } })
    )
  ).pipe(Layer.provideMerge(world.layer));
  const id = "12345678-aaaa-4321-8000-000000000000";
  await Effect.runPromise(
    Effect.gen(function* captureSilence() {
      yield* save(
        { id, source: "mac", audio: "wav", text: "Train", createdAt: 1 },
        new Uint8Array([1])
      );
      assert.deepEqual(yield* call(transcribe, { id }), { text: "" });
      assert.equal(world.records.get(id)?.transcript, undefined);
      assert.deepEqual(yield* call(transcribe, { id }), {
        text: "A train to Chur",
      });
      assert.deepEqual(yield* call(transcribe, { id }), {
        text: "A train to Chur",
      });
      assert.equal(calls, 2);
    }).pipe(Effect.provide(worker))
  );
});
