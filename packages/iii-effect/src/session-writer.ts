// The writes of one process to one kind of session, one lane per key: every `set`, `add`, `close`
// and idle check of a key runs in order, and touches that queue up while one is being written go
// out together as one compare-and-set. A write the store refuses for a passing reason (the state
// worker away, a timeout) is kept and tried again with backoff until it lands; the invocation
// that made it is told at once and goes on (session-ops.ts).
import { Deferred, Duration, Effect, FiberSet, Schedule } from "effect";

import { makeOps } from "./session-ops.ts";
import type { OpsOptions, Outcome, PendingTouch } from "./session-ops.ts";
import type { Touch } from "./session-record.ts";

type Op =
  | (PendingTouch & { readonly kind: "touch" })
  | { readonly kind: "expire" };

/** Past this many writes waiting on one key (the store away for long), new ones are refused. */
export const MAX_QUEUED = 10_000;

export const makeWriter = (options: OpsOptions) =>
  Effect.gen(function* writer() {
    const { expire, write } = makeOps(options);
    const queues = new Map<string, Op[]>();
    const lanes = yield* FiberSet.make();

    /** Run the queue of `key` until it is empty; then the lane is gone. */
    const drain = (key: string, queue: Op[]) => {
      // The batch being written: told too if the lane stops before it lands.
      let inflight: PendingTouch[] = [];
      return Effect.gen(function* drainLane() {
        while (queue.length > 0) {
          const [head] = queue;
          if (head?.kind === "expire") {
            queue.shift();
            // A touch behind it extends the session anyway.
            if (!queue.some((op) => op.kind === "touch")) {
              yield* expire(key);
            }
            continue;
          }
          const batch: PendingTouch[] = [];
          for (const op of queue) {
            if (op.kind !== "touch") {
              break;
            }
            batch.push(op);
            if (op.close) {
              break;
            }
          }
          queue.splice(0, batch.length);
          inflight = batch;
          yield* write(key, batch);
          inflight = [];
        }
      }).pipe(
        Effect.ensuring(
          Effect.suspend(() => {
            queues.delete(key);
            // Interrupted (the layer closing): whoever still waits is told.
            const left = [
              ...inflight,
              ...queue.splice(0).filter((op) => op.kind === "touch"),
            ];
            return Effect.forEach(
              left,
              (op) =>
                Deferred.succeed(op.done, {
                  dropped: false,
                  error: "worker stopping",
                }),
              { discard: true }
            );
          })
        )
      );
    };

    const enqueue = (key: string, op: Op): Effect.Effect<void> =>
      Effect.suspend(() => {
        const queue = queues.get(key);
        if (queue !== undefined) {
          if (queue.length >= MAX_QUEUED && op.kind === "touch") {
            return Deferred.succeed(op.done, {
              dropped: false,
              error: `${MAX_QUEUED} writes already wait for ${key}`,
            }).pipe(Effect.asVoid);
          }
          queue.push(op);
          return Effect.void;
        }
        const fresh: Op[] = [op];
        queues.set(key, fresh);
        return FiberSet.run(lanes, drain(key, fresh)).pipe(Effect.asVoid);
      });

    return {
      /** Write a touch (a close when `close`) and wait until it is stored, or the store failed. */
      touch: (key: string, touch: Touch, close: boolean) =>
        Effect.gen(function* touchKey() {
          const done = yield* Deferred.make<Outcome>();
          yield* enqueue(key, { close, done, kind: "touch", touch });
          return yield* Deferred.await(done);
        }),
      /** Check `key` for idleness (and stale closes) in its lane. */
      expire: (key: string) => enqueue(key, { kind: "expire" }),
      /** Keys with writes queued or under way. */
      busy: (key: string) => queues.has(key),
      /** Wait until every lane is empty, for at most `limit`. */
      flush: (limit: Duration.Duration) =>
        Effect.void.pipe(
          Effect.repeat({
            schedule: Schedule.spaced(Duration.millis(20)),
            until: () => queues.size === 0,
          }),
          Effect.timeoutOption(limit),
          Effect.asVoid
        ),
      pending: () => queues.size,
    };
  });

export type Writer = Effect.Success<ReturnType<typeof makeWriter>>;
