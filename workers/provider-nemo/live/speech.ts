// Synthetic audio only. A stock router may record the entire request in a trace.
import "iii-effect/private";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

import { applyReplacements } from "dictionary/replace";
import { Effect, Layer, Schema, Stream } from "effect";
import { TranscriptionModel } from "effect/ai";
import { layer } from "iii-effect";
import { transcriptionLayer } from "iii-effect-adapters/media-models";
import { nemoTail } from "iii-effect-adapters/nemo-transcription";
import { cleanTranscript } from "iii-effect-adapters/transcription-profile";
import {
  runSession,
  TranscriptionFailed,
} from "iii-effect-adapters/transcription-session";

import { openOpus } from "../src/opus.ts";

const [folder, model] = process.argv.slice(2);
assert.ok(
  folder !== undefined && model !== undefined,
  "Pass the synthetic packet folder and registered model id."
);
const packets = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Array(Schema.String))
);
const program = Effect.gen(function* testSpeech() {
  const recognizer = yield* TranscriptionModel.TranscriptionModel;
  for (const language of ["en", "de"] as const) {
    const words = language === "en" ? /brown fox/iu : /schöner tag/iu;
    const replace = language === "en" ? "fox" : "Tag";
    const source = packets(
      readFileSync(path.join(folder, `${language}.json`), "utf-8")
    );
    const frames = source.map((audio_base64, seq) =>
      JSON.stringify({ kind: "audio", audio_base64, seq })
    );
    frames.push(JSON.stringify({ kind: "stop", seq: source.length }));
    let verified = false;
    const result = yield* runSession(
      { language, format: "opus", sample_rate: 16_000, cleanup: "local" },
      {
        open: (options) =>
          Effect.gen(function* start() {
            const decodeOpus = yield* openOpus(options.sample_rate);
            const finish = (pcm: Uint8Array) =>
              Effect.gen(function* finishTail() {
                const wave = (yield* nemoTail(options, [], pcm)).get("file");
                assert.ok(wave instanceof Blob);
                const data = yield* Effect.promise(
                  async () => new Uint8Array(await wave.arrayBuffer())
                );
                const answer = yield* recognizer
                  .transcribe({
                    audio: { data, mediaType: "audio/wav" },
                    language,
                  })
                  .pipe(
                    Effect.mapError(
                      () => new TranscriptionFailed({ reason: "provider" })
                    )
                  );
                assert.ok(
                  words.test(answer.text),
                  "The recognizer missed the synthetic phrase."
                );
                return answer.text;
              });
            return { decodeOpus, finish };
          }),
        clean: (text, spoken, profile) =>
          cleanTranscript(
            { language: spoken, profile: profile ?? "", text },
            {
              profiles: new Map([
                ["local", { context: [], model: "offline", prompt: "" }],
              ]),
              replace: (raw) =>
                Effect.succeed(
                  applyReplacements(raw, [{ from: replace, to: "ExampleTerm" }])
                    .text
                ),
            }
          ).pipe(Effect.map((answer) => answer.text)),
      },
      Stream.fromIterable(
        frames.map((value) => ({ type: "text" as const, value }))
      ),
      (update) =>
        Effect.sync(() => {
          if (update.kind === "closed") {
            verified = update.text.includes("ExampleTerm");
          }
        })
    );
    assert.ok(verified, "The dictionary did not correct the final text.");
    assert.equal(result.samples, source.length * 320);
    console.log(
      language,
      source.length,
      "20 ms Opus packets, recognized and corrected"
    );
  }
});
const host = layer({
  name: "synthetic-speech",
  version: "0.0.0",
  description: "Synthetic speech check.",
});
await Effect.runPromise(
  program.pipe(
    Effect.provide(transcriptionLayer({ model }).pipe(Layer.provide(host)))
  )
);
process.exit(0);
