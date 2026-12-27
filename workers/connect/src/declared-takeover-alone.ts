// A key given for a service and the take-over of one kept for it before (declared-takeover.ts) each
// look for no account and then make one: only one of them at a time does.
import { Effect, Semaphore } from "effect";

import { acceptedFor } from "./declared-entries.ts";

const alone = Semaphore.makeUnsafe(1);

/** Runs a take-over with no key being given meanwhile. */
export const takeOverAlone = <A, E, R>(takesOver: Effect.Effect<A, E, R>) =>
  alone.withPermit(takesOver);

/** Runs what connects a given key, with no take-over meanwhile where the service has one. */
export const besideTakeOver = <A, E, R>(
  service: string,
  connects: Effect.Effect<A, E, R>
) =>
  acceptedFor(service).pipe(
    Effect.flatMap((declared) =>
      declared?.entry.takes_kept === true
        ? alone.withPermit(connects)
        : connects
    )
  );
