// The front door with reading aloud, a stand-in for iii's voice worker, and the stand-in proxy of the
// clean-up's tests, which keeps every byte it was sent.
import assert from "node:assert/strict";
import { once } from "node:events";

import { Effect, Layer, Logger, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import type { WideEvent } from "evlog";
import type { CallFailed } from "iii-effect";
import {
  defineFunction,
  implement,
  memoryState,
  serve,
  testLayer,
  waitFor,
} from "iii-effect";

import type { KeyCap } from "../src/cap-settings.ts";
import { frontDoorWith } from "../src/front-door.ts";
import { conversation, turnLive } from "../src/turns.ts";
import { proxyStandIn } from "./cleanup-door-fixture.ts";
import { doorBeside, freePort } from "./door-fixture.ts";
import { KEYS, raw } from "./limits-door-fixture.ts";

export const PATH = "/v1/audio/speech";
export const TEXT = "The made-up harbour opens at nine.";
/** Bytes that are no text, so that a sound changed on its way is noticed. */
export const SOUND = Buffer.from([0x52, 0x49, 0x46, 0x46, 0, 255, 128, 10, 13]);

/** As the voice worker has it (voice/src/functions/speak.rs), for a stand-in. */
const speak = defineFunction({
  description: "Stand-in for the voice worker's reading.",
  id: "voice::speak",
  input: Schema.Struct({
    agreed: Schema.optionalKey(Schema.Array(Schema.String)),
    speed: Schema.optionalKey(Schema.Finite),
    text: Schema.String,
    voice: Schema.optionalKey(Schema.String),
  }),
  output: Schema.Struct({
    audio_base64: Schema.optionalKey(Schema.String),
    backend: Schema.String,
    duration_secs: Schema.optionalKey(Schema.Finite),
    fell_back: Schema.optionalKey(Schema.Boolean),
    mime: Schema.optionalKey(Schema.String),
    model: Schema.optionalKey(Schema.String),
    played: Schema.Boolean,
    provider: Schema.optionalKey(Schema.String),
    speech_id: Schema.String,
  }),
});
type Spoken = typeof speak.output.Type;
type Voice = (input: typeof speak.input.Type) => Effect.Effect<Spoken>;

export const SPOKEN: Spoken = {
  audio_base64: SOUND.toString("base64"),
  backend: "router",
  duration_secs: 2.5,
  fell_back: false,
  mime: "audio/wav",
  model: "small-voice",
  played: false,
  provider: "example",
  speech_id: "s_1",
};
const reads: Voice = () => Effect.succeed(SPOKEN);

const Bound = Schema.Struct({ port: Schema.Int });

export interface Door {
  readonly port: number;
  readonly events: readonly WideEvent[];
  /** What the voice worker was asked. */
  readonly asked: readonly (typeof speak.input.Type)[];
  /** Every request the proxy got. */
  readonly reached: () => readonly string[];
}

export const withSpeech = async (
  options: {
    readonly caps?: readonly KeyCap[];
    readonly on?: boolean;
    /** The proxy cannot say whether a key is good. */
    readonly proxyBroken?: boolean;
    /** How the call of Voice fails, as the engine hands it back. */
    readonly failure?: CallFailed;
    /** Null for an engine without the voice worker. */
    readonly voice?: Voice | null;
  },
  check: (door: Door) => Promise<void>
) => {
  const {
    caps = [],
    failure,
    on = true,
    proxyBroken = false,
    voice = reads,
  } = options;
  const proxy = proxyStandIn(proxyBroken);
  const logged: unknown[] = [];
  const events: WideEvent[] = [];
  const asked: (typeof speak.input.Type)[] = [];
  proxy.server.listen(0, "127.0.0.1");
  await once(proxy.server, "listening");
  const { port: proxyPort } = Schema.decodeUnknownSync(Bound)(
    proxy.server.address()
  );
  const port = await freePort();
  const worker = testLayer({
    intercept: ({ functionId }, proceed) =>
      failure !== undefined && functionId === speak.id
        ? Effect.fail(failure)
        : proceed,
    onEvent: (event) => {
      events.push(event);
    },
    state: memoryState(),
  });
  const standIn =
    voice === null
      ? Layer.empty
      : serve(
          implement(speak, (input) => {
            asked.push(input);
            return voice(input);
          })
        );
  const layer = Layer.mergeAll(frontDoorWith(30), standIn).pipe(
    Layer.provide(serve(turnLive)),
    Layer.provide(
      Layer.succeed(HttpClient.HttpClient)(
        HttpClient.make((req) =>
          Effect.succeed(HttpClientResponse.fromWeb(req, Response.json({})))
        )
      )
    ),
    Layer.provide(conversation.layer),
    Layer.provide(
      doorBeside(port, proxyPort, caps, worker, false, undefined, undefined, on)
    )
  );
  try {
    await Effect.runPromise(
      Effect.gen(function* run() {
        yield* Layer.build(layer);
        yield* waitFor(
          "the listener",
          Effect.promise(async () => {
            const answer = await raw(port, "/v1/iii").catch(() => null);
            return answer?.status === 404;
          })
        );
        yield* Effect.promise(async () => {
          await check({ asked, events, port, reached: () => proxy.requests });
        });
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Logger.layer(
            [
              Logger.make(({ cause, message }) => {
                logged.push(message, String(cause));
              }),
            ],
            { mergeWithExisting: true }
          )
        )
      )
    );
    // No test's text may be in what the worker logs, whatever the test is about.
    assert.ok(!JSON.stringify(logged).includes(TEXT), "text in the log");
  } finally {
    proxy.close();
  }
  return events;
};

/** What an app sends by OpenAI's speech API. */
export const SPEECH = { input: TEXT, model: "tts-1", voice: "alloy" };

/** Sends `payload` as it is, so that a test can send what is no JSON. */
export const postText = async (
  port: number,
  payload: string,
  key: string | null = KEYS.narrow,
  signal: AbortSignal | null = null
) => {
  const headers = new Headers({ "content-type": "application/json" });
  if (key !== null) {
    headers.set("authorization", `Bearer ${key}`);
  }
  const response = await fetch(`http://127.0.0.1:${port}${PATH}`, {
    body: payload,
    headers,
    method: "POST",
    signal,
  });
  const bytes = Buffer.from(await response.arrayBuffer());
  return {
    bytes,
    headers: response.headers,
    status: response.status,
    text: bytes.toString("utf-8"),
  };
};

export const post = async (
  port: number,
  body: Readonly<Record<string, Schema.Json>>,
  key: string | null = KEYS.narrow,
  signal: AbortSignal | null = null
) => await postText(port, JSON.stringify(body), key, signal);
