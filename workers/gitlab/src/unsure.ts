// A change GitLab did not answer for: it may have been made all the same, so it is looked at.
import {
  AnswerTooLarge,
  ServiceUnavailable,
  UnexpectedAnswer,
} from "connect/service";
import { Effect } from "effect";

import { ServiceRefused } from "./contracts.ts";
import type { Failure } from "./contracts.ts";

type Fails = typeof Failure.Type;
/** Whether GitLab may have made the change all the same: it failed, answered something else, or nothing. */
const mayBeMade = (failure: Fails): boolean =>
  failure instanceof ServiceUnavailable ||
  failure instanceof UnexpectedAnswer ||
  failure instanceof AnswerTooLarge ||
  (failure instanceof ServiceRefused && failure.status >= 500);

/**
 * What GitLab has after a change, and whether it said so itself. A clear refusal stays one. After anything
 * else `look` asks once; when that says nothing either, the call fails with `what` may have changed.
 */
export const orLook = <A, R>(
  sent: Effect.Effect<A, Fails, R>,
  look: Effect.Effect<A, Fails, R>,
  what: string
) =>
  sent.pipe(
    Effect.map((has) => ({ has, isAnswered: true })),
    Effect.catchIf(mayBeMade, () =>
      look.pipe(
        Effect.map((has) => ({ has, isAnswered: false })),
        Effect.mapError(
          () =>
            new UnexpectedAnswer({
              reason: `${what} may have been changed, and GitLab could not be asked: look before anything else`,
              service: "GitLab",
            })
        )
      )
    )
  );
