// The whole chain on a scratch engine with stock voice and llm-router: dictates WAV files (16 kHz,
// 16-bit, mono) at the speed they are spoken, as a microphone does, and prints when each text came.
//   pnpm engine --with voice
//   SHERPA_MODELS_DIR=… SHERPA_PYTHON=… pnpm --filter provider-sherpa dev   (with Parakeet Ultra installed)
//   pnpm --filter provider-sherpa live <file.wav>…
// Use synthetic or freely licensed speech: the text is printed.
import "iii-effect/private";
import "../../../scripts/engine-check.ts";
import { readFileSync } from "node:fs";
import path from "node:path";

import { Effect, Layer, Schema } from "effect";
import { call, defineFunction, implement, layer, serve } from "iii-effect";

const RATE = 16_000;
/** 100 ms, as voice's own page sends it. */
const PIECE = (RATE / 10) * 2;
const WAV_HEADER = 44;

const name = `dictation-proof-${process.pid}`;
const Event = Schema.Struct({
  kind: Schema.String,
  problem: Schema.optionalKey(Schema.Unknown),
  text: Schema.optionalKey(Schema.String),
});
const listen = defineFunction({
  description: "Receives the events of the dictation.",
  id: `${name}::on-transcript`,
  input: Event,
  output: Schema.Struct({}),
});
const choose = defineFunction({
  description: "Choose who listens.",
  id: "voice::choices::set",
  input: Schema.Struct({
    for: Schema.String,
    live_words: Schema.Boolean,
    live_words_from: Schema.String,
    option: Schema.String,
  }),
  output: Schema.Unknown,
});
const start = defineFunction({
  description: "Open a dictation.",
  id: "voice::dictation::start",
  input: Schema.Struct({
    language: Schema.optionalKey(Schema.String),
    output_function_id: Schema.String,
  }),
  output: Schema.Struct({
    live_words: Schema.Boolean,
    model: Schema.String,
    session_id: Schema.String,
  }),
});
const push = defineFunction({
  description: "Feed a dictation.",
  id: "voice::dictation::push",
  input: Schema.Struct({
    pcm16_base64: Schema.String,
    seq: Schema.Int,
    session_id: Schema.String,
  }),
  output: Schema.Unknown,
});
const stop = defineFunction({
  description: "End a dictation.",
  id: "voice::dictation::stop",
  input: Schema.Struct({
    cleanup: Schema.Boolean,
    session_id: Schema.String,
  }),
  output: Schema.Struct({
    error: Schema.optionalKey(Schema.String),
    problem: Schema.optionalKey(Schema.Unknown),
    text: Schema.String,
  }),
});

let began = 0;
const at = () => `${((Date.now() - began) / 1000).toFixed(1)}s`;
const listener = implement(listen, (event) =>
  Effect.sync(() => {
    console.log(
      `  ${at()} ${event.kind} ${JSON.stringify(event.text ?? "")}${event.problem === undefined ? "" : ` ${JSON.stringify(event.problem)}`}`
    );
    return {};
  })
);

const dictate = (file: string) =>
  Effect.gen(function* dictateFile() {
    const sound = readFileSync(file).subarray(WAV_HEADER);
    const base = path.basename(file, ".wav");
    const session = yield* call(start, {
      language: base.slice(0, 2),
      output_function_id: listen.id,
    });
    console.log(
      `${base}: ${(sound.length / 2 / RATE).toFixed(1)}s of sound, live words ${session.live_words}, ${session.model}`
    );
    began = Date.now();
    for (let seq = 0; seq * PIECE < sound.length; seq += 1) {
      const due = began + (seq + 1) * 100 - Date.now();
      yield* Effect.sleep(Math.max(0, due));
      yield* call(push, {
        pcm16_base64: sound
          .subarray(seq * PIECE, (seq + 1) * PIECE)
          .toString("base64"),
        seq: seq + 1,
        session_id: session.session_id,
      });
    }
    const said = Date.now();
    const answer = yield* call(stop, {
      cleanup: false,
      session_id: session.session_id,
    });
    console.log(
      `  answer ${((Date.now() - said) / 1000).toFixed(1)}s after the last sound: ${JSON.stringify(answer)}`
    );
  });

await Effect.runPromise(
  Effect.gen(function* proof() {
    yield* call(choose, {
      for: "listening",
      live_words: true,
      live_words_from: "service:sherpa",
      option: "service:sherpa",
    });
    yield* Effect.forEach(process.argv.slice(2), dictate, { discard: true });
  }).pipe(
    Effect.provide(
      serve(listener).pipe(
        Layer.provideMerge(
          layer({
            description: "Dictates synthetic speech.",
            name,
            version: "0.0.0",
          })
        )
      )
    )
  )
);
process.exit(0);
