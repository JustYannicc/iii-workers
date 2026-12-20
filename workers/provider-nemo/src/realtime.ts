// NeMo-Speech.cpp v0.3.1, server/http/http_server.cpp. Only an acknowledged
// client commit identifies an exact sample boundary. audio_processed does not.
import { promisify } from "node:util";

import { Cause, Effect, Option, Queue, Schema } from "effect";
import { nemoSessionUpdate } from "iii-effect-adapters/nemo-transcription";
import { TranscriptionFailed } from "iii-effect-adapters/transcription-session";
import type { Session } from "iii-effect-adapters/transcription-session";
import { WebSocket } from "ws";

import type { Endpoint } from "./recognition.ts";

const created = "session.created";
const updated = "session.updated";
const committed = "input_audio_buffer.committed";
const partial = "conversation.item.input_audio_transcription.delta";
const complete = "conversation.item.input_audio_transcription.completed";
const event = Schema.Union([
  Schema.Struct({
    type: Schema.Literal(created),
    session: Schema.Struct({ model: Schema.String }),
  }),
  Schema.Struct({ type: Schema.Literal(updated) }),
  Schema.Struct({ type: Schema.Literal(committed) }),
  Schema.Struct({ type: Schema.Literal(partial), delta: Schema.String }),
  Schema.Struct({ type: Schema.Literal(complete), transcript: Schema.String }),
]);
const parse = Schema.decodeUnknownOption(Schema.fromJsonString(event));
const failed = () => new TranscriptionFailed({ reason: "provider" });
const timeout = () =>
  Effect.fail(new TranscriptionFailed({ reason: "timeout" }));

const connect = (server: Endpoint) =>
  Effect.gen(function* openSocket() {
    const messages = yield* Queue.make<typeof event.Type, TranscriptionFailed>({
      capacity: 32,
    });
    const socket = yield* Effect.acquireRelease(
      Effect.try({
        try: () =>
          new WebSocket(
            `ws://127.0.0.1:${server.port}/v1/audio/transcriptions/realtime`,
            {
              handshakeTimeout: 5000,
              maxPayload: 512_000,
              perMessageDeflate: false,
              followRedirects: false,
            }
          ),
        catch: failed,
      }),
      (ws) =>
        Effect.sync(() => {
          ws.terminate();
        })
    );
    const stop = () => {
      Queue.failCauseUnsafe(messages, Cause.fail(failed()));
    };
    socket.on("error", stop);
    socket.on("close", stop);
    socket.on("message", (data, binary) => {
      const decoded =
        !binary && Buffer.isBuffer(data)
          ? parse(data.toString("utf-8"))
          : Option.none();
      if (
        Option.isNone(decoded) ||
        !Queue.offerUnsafe(messages, decoded.value)
      ) {
        stop();
        socket.terminate();
      }
    });
    const write = promisify(socket.send.bind(socket));
    const send = (data: string | Uint8Array) =>
      Effect.tryPromise({
        try: async () => {
          await write(data);
        },
        catch: failed,
      }).pipe(
        Effect.timeoutOrElse({ duration: "10 seconds", orElse: timeout })
      );
    return { messages, send };
  });

export const livePass = (
  server: Endpoint,
  request: Parameters<Session["open"]>[0],
  hints: readonly string[]
) =>
  Effect.gen(function* openLive() {
    const config = yield* nemoSessionUpdate(request, hints);
    const { messages, send } = yield* connect(server);
    const next = Queue.take(messages);
    const hello = yield* next;
    if (hello.type !== created || hello.session.model !== server.model) {
      return yield* failed();
    }
    yield* send(JSON.stringify(config));
    if ((yield* next).type !== updated) {
      return yield* failed();
    }
    let samples = 0;
    let boundary = 0;
    let stable = "";
    let tentative = "";
    let completed = false;
    const accept = (update: typeof event.Type) => {
      if (update.type === partial) {
        // The wire does not distinguish suffixes from revisions. Never
        // promote a tentative hypothesis to committed text.
        tentative += update.delta;
      } else if (update.type === complete) {
        completed = true;
        stable = [stable, update.transcript.trim()].filter(Boolean).join(" ");
        tentative = "";
      } else {
        return false;
      }
      return stable.length + tentative.length <= 100_000;
    };

    const commit = Effect.gen(function* commitWindow() {
      yield* send(JSON.stringify({ type: "input_audio_buffer.commit" }));
      while (true) {
        const update = yield* next;
        if (update.type === committed) {
          if (!completed || tentative !== "") {
            return yield* failed();
          }
          const text = stable;
          stable = "";
          completed = false;
          boundary = samples;
          return { text, through: boundary };
        }
        if (!accept(update)) {
          return yield* failed();
        }
      }
    }).pipe(Effect.timeoutOrElse({ duration: "30 seconds", orElse: timeout }));

    return (pcm: Uint8Array) =>
      Effect.gen(function* push() {
        yield* send(pcm);
        samples += pcm.length / 2;
        const pending = yield* Queue.clear(messages);
        for (const update of pending) {
          if (!accept(update)) {
            return yield* failed();
          }
        }
        if (samples - boundary >= request.sample_rate * 25) {
          return yield* commit;
        }
        return pending.length === 0
          ? undefined
          : { text: [stable, tentative].filter(Boolean).join(" ") };
      });
  }).pipe(Effect.timeoutOrElse({ duration: "15 seconds", orElse: timeout }));
