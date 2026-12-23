// A slow observer must never delay dispatch. One pending read covers a burst.
import { Context, Effect, Layer, Queue } from "effect";
import { implement, isObserved, raise } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { statusChanged } from "./contracts.ts";
import type { deliveryStatus, OutboxUnavailable } from "./contracts.ts";

type Counts = typeof statusChanged.input.Type;
type Status = typeof deliveryStatus.output.Type;

export const statusChangedLive = implement(statusChanged, (counts) =>
  Effect.succeed(counts)
);

const refresh = Context.Reference<Effect.Effect<void>>("notify/RefreshStatus", {
  defaultValue: () => Effect.void,
});
export const refreshStatus = Effect.flatten(refresh);

const empty: Counts = {
  pending: 0,
  retrying: 0,
  unknown: 0,
  expired: 0,
  storageFailure: false,
};

export const statusUpdates = (
  report: Effect.Effect<
    Status,
    InstanceType<typeof OutboxUnavailable>,
    IIIWorker
  >
) =>
  Layer.effect(
    refresh,
    Effect.gen(function* updates() {
      const requests = yield* Queue.dropping<undefined>(1);
      let last: Counts | undefined;
      yield* Effect.gen(function* announce() {
        yield* Queue.take(requests);
        if (!(yield* isObserved(statusChanged))) {
          last = undefined;
          return;
        }
        const counts = yield* report.pipe(
          Effect.match({
            onSuccess: ({
              pending,
              retrying,
              unknown,
              expired,
              storageFailure,
            }) => ({ pending, retrying, unknown, expired, storageFailure }),
            // A failed read cannot turn previous problems into a clean bill of health.
            onFailure: () => ({ ...(last ?? empty), storageFailure: true }),
          })
        );
        if (
          last &&
          last.pending === counts.pending &&
          last.retrying === counts.retrying &&
          last.unknown === counts.unknown &&
          last.expired === counts.expired &&
          last.storageFailure === counts.storageFailure
        ) {
          return;
        }
        // On failure the next sweep must announce the current state again.
        yield* raise(statusChanged, counts, { timeout: "1 second" }).pipe(
          Effect.match({
            onSuccess: () => {
              last = counts;
            },
            onFailure: () => {
              last = undefined;
            },
          })
        );
      }).pipe(Effect.forever, Effect.forkScoped);
      return Queue.offer(requests, undefined).pipe(Effect.asVoid);
    })
  );
