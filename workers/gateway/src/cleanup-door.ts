// A dictation app's chat request for the model `voice-cleanup`: the front door answers it from iii's
// `voice::cleanup` and never relays it, whatever fails. The text is never logged or recorded, only
// lengths, timings, the outcome and the model that Voice says it used.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Effect, FiberSet, Schema } from "effect";
import { call, defineFunction } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { notAllowed } from "./cap-answer.ts";
import type { capDoor } from "./cap-door.ts";
import { refuse, reply } from "./cleanup-answer.ts";
import { CLEANUP_MODEL, peekModel } from "./cleanup-peek.ts";
import { dictationOf } from "./cleanup-request.ts";
import type { Dictation, Refusal } from "./cleanup-request.ts";
import { present } from "./fields.ts";
import type { KeyLimits } from "./limits-keys.ts";
import { pathOf } from "./relay-headers.ts";
import type { Target } from "./relay.ts";
import type { TurnFacts } from "./turn-contract.ts";
import { turnDrain } from "./turn-drain.ts";
import {
  answerTurn,
  isCountedByUse,
  keyRefusals,
  RETRY_SECONDS,
} from "./voice-door.ts";
import type { Answer } from "./voice-door.ts";

/** What the door needs of iii's `voice::cleanup`. Its `text` can always be used. */
const voiceCleanup = defineFunction({
  description: "Clean up a dictated text through iii's voice worker.",
  id: "voice::cleanup",
  input: Schema.Struct({
    cleanup: Schema.Boolean,
    hints: Schema.optionalKey(Schema.Array(Schema.String)),
    text: Schema.String,
  }),
  output: Schema.Struct({
    cleanup_error: Schema.optionalKey(Schema.NullOr(Schema.String)),
    cleanup_model: Schema.optionalKey(Schema.NullOr(Schema.String)),
    text: Schema.String,
  }),
});

/** Voice stops a clean-up itself (`stt.cleanup.timeout_ms`); this only ends a wait for nobody. */
const CALL_TIMEOUT = "60 seconds";

const TOO_LARGE: Refusal = {
  code: "request_too_large",
  message: "The request is too large. Send less context with the dictation.",
  status: 413,
};
const UNAVAILABLE: Refusal = {
  code: "cleanup_unavailable",
  message:
    "The text was not cleaned up: iii's voice worker is missing, too old or not answering.",
  retryAfter: RETRY_SECONDS,
  status: 503,
};

interface Cleaned {
  readonly dictation: Dictation;
  readonly facts: NonNullable<TurnFacts["cleanup"]>;
  readonly text: string;
}

const ask = (
  dictation: Dictation
): Effect.Effect<Answer<Cleaned>, never, IIIWorker> => {
  const { hints, text } = dictation;
  // The app chose the model for it, so Voice's own switch, which is for its dictations, stays out of it.
  const asked = { cleanup: true, text };
  return call(voiceCleanup, hints.length === 0 ? asked : { ...asked, hints }, {
    timeout: CALL_TIMEOUT,
  }).pipe(
    // The failure may repeat the text, so only what kind it was is said.
    Effect.tapError(({ code }) =>
      Effect.logWarning("Voice did not clean up a dictation.", {
        missing: code === "function_not_found",
        timedOut: code === "TIMEOUT",
      })
    ),
    Effect.map((voice): Answer<Cleaned> => {
      if (voice.text.trim() === "") {
        return { refused: UNAVAILABLE };
      }
      const changed = voice.text === text ? "unchanged" : "cleaned";
      return {
        answered: {
          dictation,
          facts: {
            answerCharacters: voice.text.length,
            characters: text.length,
            result: (voice.cleanup_error ?? "") === "" ? changed : "skipped",
            ...present({ model: voice.cleanup_model ?? undefined }),
          },
          text: voice.text,
        },
      };
    }),
    Effect.orElseSucceed((): Answer<Cleaned> => ({ refused: UNAVAILABLE }))
  );
};

/** Answers the chat requests that name the door's own model, and passes every other one on. */
export const cleanupDoor = (
  limits: KeyLimits,
  capped: Effect.Success<ReturnType<typeof capDoor>>
) =>
  Effect.gen(function* cleanups() {
    const running = yield* turnDrain("dictation clean-ups");
    const run = yield* FiberSet.runtime(running)<IIIWorker>();
    const refusedKey = keyRefusals(limits, "Too many clean-ups in a minute.");

    const answerTo = (req: IncomingMessage, target: Target, body: Buffer) =>
      Effect.gen(function* answerDictation() {
        const refusal = yield* refusedKey(req, target);
        if (refusal !== undefined) {
          return { refused: refusal };
        }
        const dictation = dictationOf(body);
        return "refused" in dictation ? dictation : yield* ask(dictation);
      });

    const cleanUp = (
      req: IncomingMessage,
      res: ServerResponse,
      target: Target,
      body: Buffer
    ) =>
      answerTurn(req, res, target, {
        answer: answerTo(req, target, body),
        broken: UNAVAILABLE,
        facts: (cleaned) => ({
          model: CLEANUP_MODEL,
          streamed: cleaned?.dictation.stream === true,
          ...present({ cleanup: cleaned?.facts }),
        }),
        send: ({ dictation, text }) => {
          reply(res, text, dictation.stream);
        },
      });

    let on = false;
    return {
      configure: (next: boolean) => {
        on = next;
      },
      isOn: () => on,
      /** Answers `req` when it names the door's model; else `relay` sends it on, untouched. */
      route: (
        req: IncomingMessage,
        res: ServerResponse,
        target: Target,
        relay: () => void
      ) => {
        const mayName =
          req.method === "POST" && pathOf(req.url) === "/v1/chat/completions";
        if (!on || !mayName) {
          relay();
          return;
        }
        peekModel(req, (ours, body) => {
          if (!ours) {
            relay();
            return;
          }
          if (body === undefined) {
            // A caller that sends everything before it reads gets to the answer once the rest is read
            // away. Node does that only for a request nobody has read from.
            refuse(res, TOO_LARGE);
            req.resume();
            return;
          }
          if (isCountedByUse(req, capped.caps)) {
            notAllowed(res, "cleanup");
            return;
          }
          capped.relay(req, res, (done) => {
            run(cleanUp(req, res, target, body).pipe(Effect.map(done)));
          });
        });
      },
    };
  });
