// Run only with the worktree's scratch engine. Two workers, one call, two caller-owned pipes.
import "iii-effect/private";
import "../../../scripts/engine-check.ts";
import assert from "node:assert/strict";

import { Effect, Fiber, Layer, Schema } from "effect";
import { Base64 } from "effect/encoding";
import {
  call,
  defineFunction,
  implement,
  layer,
  serve,
  waitFor,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { createChannel } from "../src/router-wire.ts";
import {
  SessionInput,
  TranscriptionFailed,
  Update,
  transcribeSession,
} from "../src/transcription-session.ts";

const name = `transcription-test-${process.pid}`;
const probe = defineFunction({
  description: "Recognise synthetic audio over two engine streams.",
  error: TranscriptionFailed,
  id: `${name}::probe`,
  input: SessionInput,
  output: Schema.Struct({ samples: Schema.Int, segments: Schema.Int }),
});
const list = defineFunction({
  description: "Find the scratch function.",
  id: "engine::functions::list",
  input: Schema.Struct({ include_internal: Schema.Boolean }),
  output: Schema.Struct({
    functions: Schema.Array(Schema.Struct({ function_id: Schema.String })),
  }),
});

const first = new Uint8Array(3200).fill(1);
const second = new Uint8Array(3200).fill(2);
const handler = implement(probe, (input) =>
  transcribeSession(input, {
    clean: (text) => Effect.succeed(text.toUpperCase()),
    open: () =>
      Effect.succeed({
        finish: (pcm) => {
          assert.deepEqual(pcm, second);
          return Effect.succeed("two");
        },
        push: (pcm) =>
          Effect.succeed(
            pcm[0] === 1 ? { text: "one" } : { text: "one ", through: 1600 }
          ),
      }),
  })
);

const program = Effect.gen(function* run() {
  const caller = yield* Effect.context<IIIWorker>();
  yield* waitFor(
    "the scratch transcription function",
    call(list, { include_internal: true }).pipe(
      Effect.map(({ functions }) =>
        functions.some((entry) => entry.function_id === probe.id)
      ),
      Effect.provide(caller),
      Effect.orDie
    )
  );
  const audio = yield* call(createChannel, {});
  const updates = yield* call(createChannel, {});
  const task = yield* call(
    probe,
    {
      audio: audio.reader,
      format: "pcm16",
      language: "en",
      sample_rate: 16_000,
      writer_ref: updates.writer,
    },
    { dispatch: "remote" }
  ).pipe(Effect.forkScoped);
  const messages = updates.reader.messages();
  const read = Effect.gen(function* readOne() {
    const next = yield* Effect.promise(async () => await messages.next());
    assert.equal(next.done, false);
    return yield* Schema.decodeUnknownEffect(Update)(next.value);
  });
  const write = (seq: number, pcm: Uint8Array) =>
    Effect.promise(async () => {
      await audio.writer.send({
        audio_base64: Base64.encode(pcm),
        kind: "audio",
        seq,
      });
    });
  yield* write(0, first);
  assert.deepEqual(yield* read, { kind: "partial", segment: 0, text: "one" });
  yield* write(1, second);
  assert.deepEqual(yield* read, { kind: "final", segment: 0, text: "one " });
  yield* Effect.promise(async () => {
    await audio.writer.send({ kind: "stop", seq: 2 });
    await audio.writer.close();
  });
  assert.deepEqual(yield* read, { kind: "final", segment: 1, text: "two" });
  assert.deepEqual(yield* read, {
    kind: "closed",
    segment: 2,
    text: "ONE TWO",
  });
  assert.equal(
    (yield* Effect.promise(async () => await messages.next())).done,
    true
  );
  assert.deepEqual(yield* Fiber.join(task), { samples: 3200, segments: 2 });
});

const worker = (id: string) =>
  layer({ description: "Synthetic audio test.", name: id, version: "0.0.0" });
await Effect.runPromise(
  program.pipe(
    Effect.scoped,
    Effect.timeout("20 seconds"),
    Effect.provide(
      Layer.merge(
        serve(handler).pipe(Layer.provide(worker(name))),
        worker(`${name}-caller`)
      )
    )
  )
);
console.log(
  "One call, partial before second packet, stable prefix, tail only, closed."
);
process.exit(0);
