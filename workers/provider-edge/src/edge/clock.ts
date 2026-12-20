// The token is cut from the current time, so a host whose clock is off is refused (403). Edge's
// answer carries its own Date: the difference is kept and the next token is cut from it, as
// edge-tts does. Also the per-request query and cookie every request to Edge carries.
import { randomBytes } from "node:crypto";

import { Data, Effect, Ref } from "effect";

import { SEC_MS_GEC_VERSION } from "./endpoint.ts";
import { secMsGec } from "./token.ts";

/** Edge refused the token and the clock was corrected from its answer: try once more. */
export class ClockMoved extends Data.TaggedError("ClockMoved") {}

/** A request's token query, and the correction it was cut with. */
export interface Signed {
  /** `&Sec-MS-GEC=…&Sec-MS-GEC-Version=…`. */
  readonly query: string;
  readonly skew: number;
}

export interface Clock {
  readonly sign: Effect.Effect<Signed>;
  /**
   * Take the server's Date from a refusal of a request signed with `used`, and keep its
   * difference from this host's clock. True when the clock was set, by this answer or by
   * another request's since `used` was signed; false when the answer carries no Date.
   */
  readonly correct: (
    serverDate: string | undefined,
    used: Signed
  ) => Effect.Effect<boolean>;
}

export const makeClock: Effect.Effect<Clock> = Effect.gen(function* clock() {
  const skew = yield* Ref.make(0);
  return {
    correct: (serverDate, used) => {
      const server =
        serverDate === undefined ? Number.NaN : Date.parse(serverDate) / 1000;
      // In one step: a request refused at the same moment as another sees its correction.
      return Ref.modify(skew, (current) => {
        if (current !== used.skew) {
          return [true, current];
        }
        if (!Number.isFinite(server)) {
          return [false, current];
        }
        // Any difference, as edge-tts does: a token cut just before a five-minute window ends
        // can arrive just after it.
        return [true, server - Date.now() / 1000];
      });
    },
    sign: Ref.get(skew).pipe(
      Effect.map((seconds) => ({
        query: `&Sec-MS-GEC=${secMsGec(Date.now() / 1000 + seconds)}&Sec-MS-GEC-Version=${SEC_MS_GEC_VERSION}`,
        skew: seconds,
      }))
    ),
  };
});

/** A random `muid` cookie, as the browser sends one. */
export const muidCookie = () =>
  `muid=${randomBytes(16).toString("hex").toUpperCase()};`;
