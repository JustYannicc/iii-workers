// Edge's read-aloud service as the worker uses it: speak a text in turns, each turn tried again
// with a growing wait while the failure may pass, and read the voice list. One clock correction
// is shared by both, since both are cut from the same token.
import { Context, Effect, Layer, Schedule } from "effect";
import { absurd } from "effect/Function";
import { HttpClient, HttpClientRequest } from "effect/http";

import { EdgeRefused, EdgeUnavailable, NoAudio } from "../contracts.ts";
import { ClockMoved, makeClock, muidCookie } from "./clock.ts";
import {
  EdgeEndpoint,
  SOCKET_HEADERS,
  VOICE_LIST_HEADERS,
} from "./endpoint.ts";
import { configMessage, connectionId, ssmlMessage } from "./protocol.ts";
import type { OutputFormat } from "./protocol.ts";
import { runTurn, TurnFailed } from "./turn.ts";
import type { Turn, TurnProblem } from "./turn.ts";

export interface TurnOptions {
  readonly voice: string;
  /** SSML rate, such as `+25%`. */
  readonly rate: string;
  readonly format: OutputFormat;
  readonly attempts: number;
  readonly silence: number;
}

/** One turn's answer and how many connections it took, clock retries included. */
export interface Spoken extends Turn {
  readonly connections: number;
}

export type EdgeFailure = EdgeRefused | EdgeUnavailable | NoAudio;

const FIRST_WAIT = "400 millis";
const BUSY_WAIT = "500 millis";
/** Under llm-router's own 10 s wait for a provider's voices. */
const VOICE_LIST_SECONDS = 8;
const VOICE_LIST_TIMEOUT = `${VOICE_LIST_SECONDS} seconds`;

/** Whether another attempt may pass: the network, a dropped socket, a quiet or busy service. */
const passing = (problem: TurnProblem): boolean => {
  switch (problem.kind) {
    case "closed":
    case "silent":
    case "network": {
      return true;
    }
    case "refused": {
      return problem.status === 429 || problem.status >= 500;
    }
    case "clock":
    case "unexpected": {
      return false;
    }
    default: {
      return absurd(problem);
    }
  }
};

const said = (problem: TurnProblem): EdgeFailure => {
  switch (problem.kind) {
    case "refused": {
      return new EdgeRefused({
        reason:
          problem.status === 403
            ? "token rejected (HTTP 403)"
            : `HTTP ${problem.status}`,
        status: problem.status,
      });
    }
    case "clock": {
      return new EdgeRefused({
        reason: "token rejected, even with the clock corrected (HTTP 403)",
        status: 403,
      });
    }
    case "closed": {
      const when = problem.audio
        ? "before the audio was finished"
        : "before any audio";
      return new EdgeUnavailable({
        reason: `it closed the connection (${problem.code}) ${when}`,
      });
    }
    case "silent": {
      return new EdgeUnavailable({
        reason: `it went quiet for ${problem.seconds} s`,
      });
    }
    case "network": {
      return new EdgeUnavailable({
        reason: `the connection failed: ${problem.detail}`,
      });
    }
    case "unexpected": {
      return new EdgeUnavailable({
        reason: `it answered with ${problem.detail}`,
      });
    }
    default: {
      return absurd(problem);
    }
  }
};

export class Edge extends Context.Service<
  Edge,
  {
    /** One turn of already-escaped text. */
    readonly turn: (
      escapedText: string,
      options: TurnOptions
    ) => Effect.Effect<Spoken, EdgeFailure>;
    /** Edge's voice list as it sends it. */
    readonly voiceList: Effect.Effect<unknown, EdgeRefused | EdgeUnavailable>;
  }
>()("provider-edge/Edge") {}

export const edgeLayer: Layer.Layer<
  Edge,
  never,
  EdgeEndpoint | HttpClient.HttpClient
> = Layer.effect(
  Edge,
  Effect.gen(function* edge() {
    const endpoint = yield* EdgeEndpoint;
    const client = yield* HttpClient.HttpClient;
    const clock = yield* makeClock;

    /** One signed connection; a refused token whose answer moves the clock is `ClockMoved`. */
    const once = (
      escapedText: string,
      options: TurnOptions,
      counted: { connections: number }
    ) =>
      Effect.gen(function* signedTurn() {
        counted.connections += 1;
        const signed = yield* clock.sign;
        const now = new Date();
        return yield* runTurn({
          headers: { ...SOCKET_HEADERS, Cookie: muidCookie() },
          messages: [
            configMessage(options.format, now),
            ssmlMessage(options.voice, options.rate, escapedText, now),
          ],
          silence: options.silence,
          url: `${endpoint.socket}&ConnectionId=${connectionId()}${signed.query}`,
        }).pipe(
          Effect.catchTag("TurnFailed", (failed) => {
            const { problem } = failed;
            if (problem.kind !== "refused" || problem.status !== 403) {
              return Effect.fail(failed);
            }
            return clock
              .correct(problem.date, signed)
              .pipe(
                Effect.flatMap((moved) =>
                  Effect.fail(moved ? new ClockMoved() : failed)
                )
              );
          })
        );
      });

    // A refused token is signed once more from the corrected clock, within the same attempt.
    const attempt = (
      escapedText: string,
      options: TurnOptions,
      counted: { connections: number }
    ) =>
      once(escapedText, options, counted).pipe(
        Effect.catchTag("ClockMoved", () =>
          once(escapedText, options, counted).pipe(
            Effect.catchTag("ClockMoved", () =>
              Effect.fail(new TurnFailed({ problem: { kind: "clock" } }))
            )
          )
        )
      );

    const turn = (escapedText: string, options: TurnOptions) =>
      Effect.gen(function* speakTurn() {
        const counted = { connections: 0 };
        const spoken = yield* Effect.suspend(() =>
          attempt(escapedText, options, counted)
        ).pipe(
          Effect.retry({
            schedule: Schedule.exponential(FIRST_WAIT),
            times: options.attempts - 1,
            while: (failed) => passing(failed.problem),
          }),
          Effect.mapError((failed) => said(failed.problem))
        );
        if (spoken.audio.length === 0) {
          return yield* new NoAudio({
            reason:
              "it finished without audio; the voice may not be able to say this text",
          });
        }
        return { ...spoken, connections: counted.connections };
      });

    const fetchList = Effect.gen(function* fetchVoiceList() {
      const signed = yield* clock.sign;
      const response = yield* client.execute(
        HttpClientRequest.get(`${endpoint.voices}${signed.query}`).pipe(
          HttpClientRequest.setHeaders({
            ...VOICE_LIST_HEADERS,
            Cookie: muidCookie(),
          })
        )
      );
      if (response.status === 403) {
        const moved = yield* clock.correct(response.headers.date, signed);
        return yield* moved
          ? new ClockMoved()
          : new EdgeRefused({
              reason: "token rejected (HTTP 403)",
              status: 403,
            });
      }
      if (response.status < 200 || response.status >= 300) {
        return yield* new EdgeRefused({
          reason: `the voice list answered HTTP ${response.status}`,
          status: response.status,
        });
      }
      return yield* response.json;
    }).pipe(
      Effect.catchTag("HttpClientError", (failure) =>
        Effect.fail(
          new EdgeUnavailable({
            reason: `the voice list could not be read: ${failure.reason._tag}`,
          })
        )
      )
    );

    return Edge.of({
      turn,
      // A 403 that moved the clock is signed once more, and a busy service (429, 5xx) asked
      // once more after a short wait: each on its own, all within a bound under the router's own
      // wait for a voice list.
      voiceList: fetchList.pipe(
        Effect.retry({
          times: 1,
          while: (failed) => failed._tag === "ClockMoved",
        }),
        Effect.retry({
          schedule: Schedule.spaced(BUSY_WAIT),
          times: 1,
          while: (failed) =>
            failed._tag === "EdgeRefused" &&
            failed.status !== undefined &&
            (failed.status === 429 || failed.status >= 500),
        }),
        Effect.catchTag("ClockMoved", () =>
          Effect.fail(
            new EdgeRefused({
              reason:
                "token rejected, even with the clock corrected (HTTP 403)",
              status: 403,
            })
          )
        ),
        Effect.timeoutOrElse({
          duration: VOICE_LIST_TIMEOUT,
          orElse: () =>
            Effect.fail(
              new EdgeUnavailable({
                reason: `the voice list took longer than ${VOICE_LIST_SECONDS} s`,
              })
            ),
        })
      ),
    });
  })
);
