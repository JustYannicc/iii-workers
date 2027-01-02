// A request to read a text aloud, `POST /v1/audio/speech`: while the setting is on, the front door
// answers every one from iii's `voice::speak` and relays none, whatever fails. The text is never
// logged or recorded, only its length, the sound's, and what Voice says it read with.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Effect, FiberSet, Option, Schema } from "effect";
import { call, defineFunction } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { notAllowed } from "./cap-answer.ts";
import type { capDoor } from "./cap-door.ts";
import type { Refusal } from "./cleanup-request.ts";
import { present } from "./fields.ts";
import type { KeyLimits } from "./limits-keys.ts";
import { pathOf } from "./relay-headers.ts";
import type { Target } from "./relay.ts";
import { readBodyBytes } from "./request-body.ts";
import { readingOf } from "./speech-request.ts";
import type { Reading } from "./speech-request.ts";
import type { TurnFacts } from "./turn-contract.ts";
import { turnDrain } from "./turn-drain.ts";
import {
  answerTurn,
  isCountedByUse,
  keyRefusals,
  RETRY_SECONDS,
} from "./voice-door.ts";
import type { Answer } from "./voice-door.ts";

export const SPEECH_ROUTE = "/v1/audio/speech";

/** What the door needs of iii's `voice::speak`. */
const voiceSpeak = defineFunction({
  description: "Read a text aloud through iii's voice worker.",
  id: "voice::speak",
  input: Schema.Struct({
    agreed: Schema.optionalKey(Schema.Array(Schema.String)),
    speed: Schema.optionalKey(Schema.Finite),
    text: Schema.String,
  }),
  output: Schema.Struct({
    audio_base64: Schema.optionalKey(Schema.NullOr(Schema.String)),
    duration_secs: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
    fell_back: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
    mime: Schema.optionalKey(Schema.NullOr(Schema.String)),
    model: Schema.optionalKey(Schema.NullOr(Schema.String)),
    provider: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
});

/** A long text on a slow voice takes this long; it only ends a wait for nobody. */
const CALL_TIMEOUT = "180 seconds";

/** The longest text with every character escaped is far smaller. */
const BODY_LIMIT = 256 * 1024;

const TOO_LARGE: Refusal = {
  code: "request_too_large",
  message: "The request is too large. Send the text in parts.",
  status: 413,
};
const CUT_SHORT: Refusal = {
  code: "invalid_request",
  message: "The request did not arrive whole.",
  status: 400,
};
const UNAVAILABLE: Refusal = {
  code: "speech_unavailable",
  message:
    "The text was not read: iii's voice worker is missing, refused it or did not answer.",
  retryAfter: RETRY_SECONDS,
  status: 503,
};

const Name = Schema.NonEmptyString.check(Schema.isMaxLength(100));
/** How Voice says that the person has not agreed to who would get the text. */
const decodeNotAgreed = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      code: Schema.Literal("not_agreed"),
      service: Schema.Struct({ id: Name, name: Name }),
    })
  )
);

/** What the caller hears when Voice did not read. Only a service's name is taken from the failure. */
const refusalFor = (message: string): Refusal => {
  const told = Option.getOrUndefined(
    decodeNotAgreed(message.slice(Math.max(0, message.indexOf("{"))))
  );
  return told === undefined
    ? UNAVAILABLE
    : {
        code: told.code,
        message: `${told.service.name} reads aloud now, and this app has no yes for it yet.`,
        service: told.service,
        status: 403,
      };
};

/** A type of sound, with its parameters, that is safe to repeat in a header. */
const SOUND = /^audio\/[\w.+-]+(?:\s*;\s*[\w.+-]+=[\w.+-]+)*$/u;

interface Sound {
  readonly bytes: Buffer;
  readonly facts: NonNullable<TurnFacts["speech"]>;
  readonly type: string;
}

const ask = (
  reading: Reading
): Effect.Effect<Answer<Sound>, never, IIIWorker> =>
  call(voiceSpeak, reading, { timeout: CALL_TIMEOUT }).pipe(
    // The failure may repeat the text, so only what kind it was is said.
    Effect.tapError(({ code }) =>
      Effect.logWarning("Voice did not read a text.", {
        missing: code === "function_not_found",
        timedOut: code === "TIMEOUT",
      })
    ),
    Effect.map((voice): Answer<Sound> => {
      const bytes = Buffer.from(voice.audio_base64 ?? "", "base64");
      const type = voice.mime ?? "";
      if (bytes.length === 0 || !SOUND.test(type)) {
        return { refused: UNAVAILABLE };
      }
      return {
        answered: {
          bytes,
          facts: {
            bytes: bytes.length,
            characters: reading.text.length,
            ...present({
              durationSecs: voice.duration_secs ?? undefined,
              fellBack: voice.fell_back ?? undefined,
              model: voice.model ?? undefined,
              provider: voice.provider ?? undefined,
            }),
          },
          type,
        },
      };
    }),
    Effect.catch(({ message }) =>
      Effect.succeed<Answer<Sound>>({ refused: refusalFor(message) })
    )
  );

const send = (res: ServerResponse, { bytes, type }: Sound) => {
  res.writeHead(200, {
    "cache-control": "no-store",
    "content-length": bytes.length,
    "content-type": type,
  });
  res.end(bytes);
};

/** Answers the requests to read a text aloud, and passes every other one on. */
export const speechDoor = (
  limits: KeyLimits,
  capped: Effect.Success<ReturnType<typeof capDoor>>
) =>
  Effect.gen(function* readings() {
    const running = yield* turnDrain("texts read aloud");
    const run = yield* FiberSet.runtime(running)<IIIWorker>();
    const refusedKey = keyRefusals(limits, "Too many texts in a minute.");

    /** `held` is the body when a cap has read it already. */
    const answerTo = (
      req: IncomingMessage,
      target: Target,
      held: Buffer | undefined
    ) =>
      Effect.gen(function* answerReading() {
        const refusal = yield* refusedKey(req, target);
        if (refusal !== undefined) {
          return { refused: refusal };
        }
        const body =
          held ??
          (yield* Effect.tryPromise(
            async () => await readBodyBytes(req, BODY_LIMIT)
          ).pipe(Effect.orElseSucceed(() => null)));
        if (body === null) {
          return { refused: CUT_SHORT };
        }
        if (body === undefined || body.length > BODY_LIMIT) {
          return { refused: TOO_LARGE };
        }
        const reading = readingOf(body);
        return "refused" in reading ? reading : yield* ask(reading);
      }).pipe(
        // A caller that sends everything before it reads gets to the answer once the rest is read
        // away. Node does that only for a request nobody has read from.
        Effect.ensuring(Effect.sync(() => req.resume()))
      );

    let on = false;
    return {
      configure: (next: boolean) => {
        on = next;
      },
      /** Answers `req` when it asks for speech; else `relay` sends it on, untouched. */
      route: (
        req: IncomingMessage,
        res: ServerResponse,
        target: Target,
        relay: () => void
      ) => {
        if (!on || req.method !== "POST" || pathOf(req.url) !== SPEECH_ROUTE) {
          relay();
          return;
        }
        if (isCountedByUse(req, capped.caps)) {
          notAllowed(res, "speech");
          return;
        }
        capped.relay(req, res, (done, held) => {
          run(
            answerTurn(req, res, target, {
              answer: answerTo(req, target, held),
              broken: UNAVAILABLE,
              facts: (sound) => present({ speech: sound?.facts }),
              send: (sound) => {
                send(res, sound);
              },
            }).pipe(Effect.map(done))
          );
        });
      },
    };
  });
