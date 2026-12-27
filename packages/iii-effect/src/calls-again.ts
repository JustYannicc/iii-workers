// Making a call again that never started: for a function that acts in a person's name, which may
// have used up their approval by then. Apart from call.ts, which every page loads and none needs it.
import * as Effect from "effect/Effect";

import type { CallsAgain } from "./call.ts";
import { CallFailed } from "./failures.ts";
import { isWordOf } from "./wire-call.ts";

const AT_MOST = 2;

/**
 * Whether `failure` is function `id`'s own word that it did not start (`caller_unanswered`). One
 * it passes on from a call of its own says nothing of what it did before.
 */
const neverStarted = (failure: unknown, id: string): failure is CallFailed =>
  failure instanceof CallFailed &&
  failure.code === "caller_unanswered" &&
  isWordOf(failure, id);

/**
 * `call`, made again while the function called says it did not start: twice at most, and only what
 * reads. A write is never: the function may have looked just before whether a thing is still what the
 * person approved, and that look has to come again too. Its caller makes both again, or fails.
 */
export const untilStarted: CallsAgain = (made, { id, readOnly }, reads) =>
  reads || readOnly === true
    ? made.pipe(
        Effect.retry({
          times: AT_MOST,
          while: (failure) => neverStarted(failure, id),
        })
      )
    : made;
