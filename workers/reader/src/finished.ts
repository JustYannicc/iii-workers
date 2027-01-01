// Only a call that answers working asks for a notification. The read can finish between
// that call's timeout and this request, so wait on the same result as the next caller.
import { Deferred, Effect } from "effect";
import { implement, raise } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { onReadFinished } from "./contracts.ts";
import type { Running } from "./readings.ts";

export const onReadFinishedLive = implement(onReadFinished, (event) =>
  Effect.succeed(event)
);

const announce = ({ progress, result }: Running) =>
  Effect.gen(function* announceEnd() {
    // The registry releases waiters only after keeping the text or recording the failure.
    const ended = yield* Effect.result(Deferred.await(result));
    if (ended._tag === "Failure" && ended.failure.stopped) {
      return;
    }
    const { readId } = progress;
    yield* raise(onReadFinished, {
      at: new Date().toISOString(),
      event_id: `reader:finished:${readId}`,
      id: readId,
      kind:
        ended._tag === "Success" ? ended.success.reading.kind : progress.kind,
      reason: ended._tag === "Failure" ? ended.failure.reason : null,
      status: ended._tag === "Success" ? "done" : "failed",
    }).pipe(
      Effect.catchTag("CallFailed", ({ code }) =>
        Effect.logWarning(`${onReadFinished.id} was not raised (${code})`)
      )
    );
  });

export const makeNotifier = Effect.gen(function* makeNotifier() {
  const scope = yield* Effect.scope;
  const context = yield* Effect.context<IIIWorker>();
  const requested = new WeakSet<Running>();
  return (job: Running) =>
    Effect.suspend(() => {
      if (requested.has(job)) {
        return Effect.void;
      }
      requested.add(job);
      const send = Effect.provideContext(announce(job), context);
      return Effect.forkIn(send, scope).pipe(Effect.asVoid);
    });
});
