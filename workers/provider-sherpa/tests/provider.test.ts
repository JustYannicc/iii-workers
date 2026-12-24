import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import { call, waitFor } from "iii-effect";
import { test } from "vitest";

import {
  modelsList,
  modelsRemove,
  onRouterReady,
  refreshModels,
  SherpaFailed,
  speak,
  voices,
} from "../src/contracts.ts";
import { Engine } from "../src/engine.ts";
import { isInstalled } from "../src/store.ts";
import type { EngineCall, RouterSeen } from "./harness.ts";
import { eventOf, installKitten, KITTEN, modelFolder, run } from "./harness.ts";

const Counted = Schema.Struct({ characters: Schema.Int });
const Refused = Schema.Struct({ reason: Schema.String });
const Said = Schema.Struct({ message: Schema.String });
const Tokened = Schema.Struct({ token: Schema.String });
const Reconciled = Schema.Struct({ models: Schema.Array(Schema.Unknown) });

test("speak answers a WAV whose length is counted from its samples, with the voice asked for", async ({
  onTestFinished,
}) => {
  const folder = modelFolder(onTestFinished);
  installKitten(folder);
  const calls: EngineCall[] = [];
  const events: WideEvent[] = [];
  const result = await run(
    call(speak, {
      format: "mp3",
      language: "en",
      model: KITTEN.id,
      text: "Hello there.",
      voice: "expr-voice-2-f",
      words: true,
    }),
    { calls, events, folder }
  );
  assert.ok(result._tag === "Success");
  const answer = result.success;
  assert.equal(answer.mime, "audio/wav");
  assert.equal(answer.duration_secs, 1);
  assert.equal(answer.voice, "expr-voice-2-f");
  assert.equal(answer.words, undefined);
  const audio = Buffer.from(answer.audio_base64, "base64");
  assert.equal(audio.subarray(0, 4).toString("ascii"), "RIFF");
  assert.equal(audio.readUInt32LE(24), 24_000);
  assert.equal(audio.length, 44 + 48_000);
  const sent = calls.find((one) => one.op === "speak")?.args;
  assert.equal(sent?.sid, 1);
  assert.equal(sent?.family, "kitten");
  assert.equal(sent?.threads, 2);
  // The text never reaches the wide event; its length does.
  const event = eventOf(events, speak.id);
  assert.equal(JSON.stringify(event).includes("Hello there"), false);
  assert.equal(Schema.decodeUnknownSync(Counted)(event?.sherpa).characters, 12);
});

test("speak takes the default model and first voice, and pcm16 raw", async ({
  onTestFinished,
}) => {
  const folder = modelFolder(onTestFinished);
  installKitten(folder);
  const result = await run(call(speak, { format: "pcm16", text: "Hi." }), {
    folder,
  });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.model, KITTEN.id);
  assert.equal(result.success.voice, "expr-voice-2-m");
  assert.equal(result.success.mime, "audio/pcm;rate=24000");
  assert.equal(
    Buffer.from(result.success.audio_base64, "base64").length,
    48_000
  );
});

test("speak refuses an unknown voice, a model not installed, one not in the catalog, and no text", async ({
  onTestFinished,
}) => {
  const folder = modelFolder(onTestFinished);
  const reasonOf = async (input: {
    text: string;
    voice?: string;
    model?: string;
  }) => {
    const result = await run(call(speak, input), { folder });
    assert.ok(result._tag === "Failure");
    return Schema.decodeUnknownSync(Refused)(result.failure).reason;
  };
  assert.equal(await reasonOf({ text: "Hi." }), "not_installed");
  installKitten(folder);
  assert.equal(
    await reasonOf({ text: "Hi.", voice: "nobody" }),
    "unknown_voice"
  );
  assert.equal(
    await reasonOf({ model: "kokoro-nowhere", text: "Hi." }),
    "unknown_model"
  );
  assert.equal(await reasonOf({ text: "   " }), "no_text");
});

test("a failure router::speak passes on starts with iii's code where one fits", async ({
  onTestFinished,
}) => {
  const folder = modelFolder(onTestFinished);
  const saidOf = async (
    input: { text: string; voice?: string; model?: string },
    engine?: Layer.Layer<Engine>
  ) => {
    const options = engine === undefined ? { folder } : { engine, folder };
    const result = await run(call(speak, input), options);
    assert.ok(result._tag === "Failure");
    return Schema.decodeUnknownSync(Said)(result.failure).message;
  };
  // Voice would ask for a key at provider/not_configured, and there is none to give.
  assert.doesNotMatch(await saidOf({ text: "Hi." }), /provider\//u);
  installKitten(folder);
  assert.match(
    await saidOf({ text: "Hi.", voice: "nobody" }),
    /^provider\/voice_not_found: /u
  );
  assert.match(await saidOf({ text: " " }), /^provider\/invalid_input: /u);
  assert.match(
    await saidOf(
      { text: "Hi." },
      Layer.succeed(Engine, {
        run: () =>
          Effect.fail(
            new SherpaFailed({
              message: "the sherpa-onnx process stopped",
              model: KITTEN.id,
              reason: "engine_unavailable",
            })
          ),
      })
    ),
    /^provider\/upstream_transient: the sherpa-onnx process stopped$/u
  );
});

test("voices lists the installed models' speakers from their own files, filtered by language", async ({
  onTestFinished,
}) => {
  const folder = modelFolder(onTestFinished);
  installKitten(folder);
  const all = await run(call(voices, {}), { folder });
  assert.ok(all._tag === "Success");
  assert.deepEqual(all.success.voices[1], {
    gender: "female",
    id: "expr-voice-2-f",
    languages: ["en-US"],
    model: KITTEN.id,
    name: "expr-voice-2-f",
  });
  assert.equal(all.success.voices.length, 3);
  const german = await run(call(voices, { language: "de-DE" }), { folder });
  assert.ok(german._tag === "Success");
  assert.equal(german.success.voices.length, 0);
});

test("models::list says what is installed, filtered by language and installed", async ({
  onTestFinished,
}) => {
  const folder = modelFolder(onTestFinished);
  installKitten(folder);
  const listed = await run(
    call(modelsList, { installed: true, language: "en" }),
    { folder }
  );
  assert.ok(listed._tag === "Success");
  assert.equal(listed.success.models.length, 1);
  assert.equal(listed.success.models[0]?.installed, true);
  assert.equal(listed.success.models[0]?.installing, false);
  const none = await run(call(modelsList, { installed: false }), { folder });
  assert.ok(none._tag === "Success");
  assert.equal(none.success.models.length, 0);
});

test("the router hears of the installed models on its ready event and on a refresh, with the worker's own token", async ({
  onTestFinished,
}) => {
  const folder = modelFolder(onTestFinished);
  installKitten(folder);
  const router: RouterSeen = { reconciled: [], registered: [] };
  const result = await run(
    Effect.gen(function* routerTurns() {
      const ready = yield* call(onRouterReady, {});
      // The ready event only starts the declaration; it runs in the background.
      yield* waitFor("the declaration", () => router.reconciled.length > 0);
      const refreshed = yield* call(refreshModels, {});
      return { ready, refreshed };
    }),
    { folder, router }
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    ready: { ok: true },
    refreshed: { count: 1, ok: true },
  });
  const { token } = Schema.decodeUnknownSync(Tokened)(router.registered[0]);
  assert.match(token ?? "", /^[0-9a-f-]{36}$/u);
  assert.deepEqual(router.registered[0], {
    token,
    credential_optional: true,
    display_name: "sherpa-onnx (local)",
    id: "sherpa",
    locality: "local",
    models: [
      {
        context_window: 0,
        display_name: KITTEN.title,
        id: KITTEN.id,
        max_output_tokens: 0,
        provider: "sherpa",
        speech: { languages: ["en-US"], modality: "tts", streaming: false },
      },
    ],
    supports_model_listing: true,
    supports_voice_listing: true,
    worker_id: "provider-sherpa",
  });
  for (const sent of router.reconciled) {
    assert.equal(Schema.decodeUnknownSync(Tokened)(sent).token, token);
  }
});

test("models::remove deletes the folder, drops the loaded model and tells the router", async ({
  onTestFinished,
}) => {
  const folder = modelFolder(onTestFinished);
  installKitten(folder);
  const calls: EngineCall[] = [];
  const router: RouterSeen = { reconciled: [], registered: [] };
  const result = await run(call(modelsRemove, { model: KITTEN.id }), {
    calls,
    folder,
    router,
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { model: KITTEN.id, removed: true });
  assert.equal(isInstalled(folder, KITTEN.id), false);
  assert.deepEqual(calls.at(-1), {
    args: { prefix: `${KITTEN.id}|` },
    op: "forget",
  });
  assert.deepEqual(
    Schema.decodeUnknownSync(Reconciled)(router.reconciled.at(-1)).models,
    []
  );
});
