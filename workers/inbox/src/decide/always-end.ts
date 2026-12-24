// Ends what a person approved for the rest of a chat once it is old. The gate itself knows no end.
import type { KeyObject } from "node:crypto";

import { Clock, Effect, Option, Schedule } from "effect";
import { withLogger } from "evlog/effect";
import { EvlogLogger, saidOnce } from "iii-effect";

import { ALWAYS_MS, grantedNow } from "./always.ts";
import { sendTakeBack } from "./gate.ts";

/** Takes back every one given too long ago. One that can't be taken back now is tried again next time. */
export const endOld = (key: KeyObject) =>
  Effect.gen(function* endOldOnes() {
    const now = yield* Clock.currentTimeMillis;
    const old = (yield* grantedNow).filter(
      ({ granted_at: given }) => now - given >= ALWAYS_MS
    );
    let ended = 0;
    for (const { function_id, namespace, session_id } of old) {
      // Each by itself, so one that can't be taken back never keeps the others.
      const answer = yield* sendTakeBack(key, {
        function_id,
        session_id,
        ...(namespace !== undefined && { namespace }),
      }).pipe(saidOnce("inbox taking back an old approval", { say: "kind" }));
      ended += Option.isSome(answer) ? 1 : 0;
    }
    if (old.length > 0) {
      (yield* EvlogLogger).set({
        decide: { ended_by_age: ended, old: old.length },
      });
    }
  });

/** Looks at the start and then every minute, whether or not anybody opens the page. */
export const endOldForever = (key: KeyObject) =>
  endOld(key).pipe(
    withLogger("inbox.end-old"),
    saidOnce("inbox ending old approvals for the rest of a chat", {
      say: "kind",
    }),
    Effect.repeat(Schedule.spaced("1 minute"))
  );
