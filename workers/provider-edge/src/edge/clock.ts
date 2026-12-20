// The token is cut from the current time, so a host whose clock is off is refused (403). Edge's
// answer carries its own Date: the difference is kept and the next token is cut from it, as
// edge-tts does. Also the per-request query and cookie every request to Edge carries.
import { randomBytes } from "node:crypto";

import { Data, Effect, Ref } from "effect";

import { SEC_MS_GEC_VERSION } from "./endpoint.ts";
import { secMsGec } from "./token.ts";

/** Edge refused the token and the clock was corrected from its answer: try once more. */
export class ClockMoved extends Data.TaggedError("ClockMoved") {}

/** A skew below this is the network's own delay, not a wrong clock. */
const NOTICEABLE_SECONDS = 5;

export interface Clock {
  /** `&Sec-MS-GEC=…&Sec-MS-GEC-Version=…`, cut from the corrected time. */
  readonly query: Effect.Effect<string>;
  /**
   * Take the server's Date from a refusal. True when it moved the clock enough that another
   * attempt may pass.
   */
  readonly correct: (serverDate: string | undefined) => Effect.Effect<boolean>;
}

export const makeClock: Effect.Effect<Clock> = Effect.gen(function* clock() {
  const skew = yield* Ref.make(0);
  const now = Effect.map(
    Ref.get(skew),
    (seconds) => Date.now() / 1000 + seconds
  );
  return {
    correct: (serverDate) =>
      Effect.gen(function* correctClock() {
        const server =
          serverDate === undefined ? Number.NaN : Date.parse(serverDate) / 1000;
        if (!Number.isFinite(server)) {
          return false;
        }
        const ours = yield* now;
        const off = server - ours;
        if (Math.abs(off) < NOTICEABLE_SECONDS) {
          return false;
        }
        yield* Ref.update(skew, (seconds) => seconds + off);
        return true;
      }),
    query: now.pipe(
      Effect.map(
        (seconds) =>
          `&Sec-MS-GEC=${secMsGec(seconds)}&Sec-MS-GEC-Version=${SEC_MS_GEC_VERSION}`
      )
    ),
  };
});

/** A random `muid` cookie, as the browser sends one. */
export const muidCookie = () =>
  `muid=${randomBytes(16).toString("hex").toUpperCase()};`;
