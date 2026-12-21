// The page keeps its Stop waiting and Try again actions even if the read is unavailable.
// A poll belongs to the mounted row, so removing the row interrupts its read or delay.
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { call } from "iii-effect/client";

import { accountAttempt } from "../../src/contracts.ts";

export const untilEnded = (
  attempt: string,
  onRead?: (available: boolean) => void
) =>
  Effect.gen(function* follow() {
    for (;;) {
      const result = yield* call(
        accountAttempt,
        { attempt },
        { timeout: "20 seconds" }
      ).pipe(Effect.option);
      if (Option.isSome(result) && result.value.state !== "waiting") {
        return result.value;
      }
      onRead?.(Option.isSome(result));
      yield* Effect.sleep("3 seconds");
    }
  });
