// One key's lane: its touches, written in order as compare-and-sets in batches, and its end:
//
//   (absent) ──write──▶ open ──write "closing"──▶ closing ──emit, then delete──▶ (absent)
//                                                         └──emit, then write the next one over it
//
// Only this process writes the scope (iii allows one live process per worker name), so the lane
// knows what is stored and never waits for anyone. A write tags the value with its own id: when
// its answer is lost, the next read says whether it landed. A closing record found in the store
// is finished: emitted (unless this process emitted it already) and replaced or deleted.
import { Cause, Clock, Duration, Effect, Schedule } from "effect";

import { messageOf } from "./errors.ts";
import {
  identOf,
  newIdent,
  newWriteId,
  opened,
  parse,
  touched,
} from "./session-record.ts";
import type { End, Ident, Stored, Touch } from "./session-record.ts";
import { LATE_CALL, passing } from "./session-store.ts";
import type { SessionStore } from "./session-store.ts";

/** A touch waiting to be written, and the session its invocation was told it joined. */
export interface Pending {
  readonly touch: Touch;
  readonly close: boolean;
  readonly session: Ident | undefined;
}

/** What this process knows and owes for one key. */
export interface Entry {
  readonly key: string;
  /** Touches not stored yet, oldest first: removed once written (or dropped for good). */
  readonly queue: Pending[];
  /** The session the next touch joins; `null`: it opens one; `undefined`: read the store first. */
  next: Ident | null | undefined;
  /** The exact value stored, `null` for none; `undefined`: read it before the next write. */
  stored: unknown;
  /** The last touch, on this process's clock: the session is idle `idle` after it. */
  last: number;
  /** An idle check (or a predecessor's close to finish) is due once the queue is empty. */
  expire: boolean;
  /** A session closed while touches kept coming: the next one opened continues it. */
  closing: string | undefined;
  /** The last session this process emitted: never emitted twice here. */
  emitted: string | undefined;
  /** Why the last store call for this key failed, while it is tried again. */
  failing: string | undefined;
  running: boolean;
}

export interface LaneContext {
  readonly store: SessionStore;
  readonly idle: Duration.Duration;
  readonly emit: (session: Stored, end: End) => Effect.Effect<void>;
  /** Touches the store refused for good, or that could never be written: reported, dropped. */
  readonly report: (
    entry: Entry,
    why: string,
    touches: number
  ) => Effect.Effect<void>;
  /** A store call failed for a passing reason (`why`), or one succeeded (`undefined`). */
  readonly health: (why: string | undefined) => void;
  /** `count` touches left the queue. */
  readonly dequeued: (count: number) => void;
  /** The lane has nothing left to do. */
  readonly settled: (entry: Entry) => void;
}

// 100 ms, doubling, at most 30 s.
const backoff = Schedule.min([
  Schedule.exponential("100 millis"),
  Schedule.spaced("30 seconds"),
]);

/** The touches written together: one session's, up to and including its close. */
const nextBatch = (queue: readonly Pending[]) => {
  const batch: Pending[] = [];
  for (const op of queue) {
    if (op.session !== queue[0]?.session) {
      break;
    }
    batch.push(op);
    if (op.close) {
      break;
    }
  }
  return batch;
};

export const runLane = (ctx: LaneContext, entry: Entry) => {
  const { key } = entry;
  const idleMillis = Duration.toMillis(ctx.idle);

  /** `effect` until it succeeds: passing failures wait and go again, the stored value unknown. */
  const persist = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(
      Effect.tapError((failure) =>
        Effect.sync(() => {
          entry.stored = undefined;
          if (passing(failure)) {
            entry.failing = messageOf(failure);
            ctx.health(entry.failing);
          }
        })
      ),
      Effect.retry({ schedule: backoff, while: passing }),
      Effect.tap(() =>
        Effect.sync(() => {
          entry.failing = undefined;
          ctx.health(undefined);
        })
      )
    );

  const read = Effect.suspend(() =>
    entry.stored === undefined
      ? Effect.tap(ctx.store.get(key), (raw) =>
          Effect.sync(() => {
            entry.stored = raw ?? null;
          })
        )
      : Effect.succeed(entry.stored)
  );

  /** Delete the key: `false` when the store did not answer (the delete may still land). */
  const tryDelete = ctx.store.delete(key).pipe(
    Effect.as(true),
    Effect.catchIf(passing, () => Effect.succeed(false)),
    Effect.tap((deleted) =>
      Effect.sync(() => {
        entry.stored = deleted ? null : undefined;
      })
    )
  );

  /** `session` (closing) is still what the store holds, read afresh. */
  const stillStored = (session: Stored) =>
    Effect.suspend(() => {
      entry.stored = undefined;
      return Effect.map(persist(read), (raw) => {
        const found = parse(raw);
        return found.kind === "closing" && found.session.id === session.id;
      });
    });

  /**
   * A delete of `session` went unanswered and may still land: nothing replaces the record until
   * it has landed or cannot any more.
   */
  const removeLate = (session: Stored) =>
    Effect.gen(function* removeAfterLostAnswer() {
      while (yield* stillStored(session)) {
        yield* Effect.sleep(LATE_CALL);
        if (!(yield* stillStored(session)) || entry.queue.length > 0) {
          // Landed late; or lost, and the touches waiting replace it by compare-and-set.
          return;
        }
        if (yield* tryDelete) {
          return;
        }
      }
    });

  /** Emit a stored closing `session` (once), then delete it unless touches wait to replace it. */
  const finish = (session: Stored, end: End) =>
    Effect.gen(function* finishClose() {
      entry.closing = session.id;
      // Emitted, recorded and deleted together: a stop never falls between them.
      const lost = yield* Effect.uninterruptible(
        Effect.gen(function* emitAndDelete() {
          if (entry.emitted !== session.id) {
            yield* ctx.emit(session, end);
            entry.emitted = session.id;
          }
          return entry.queue.length === 0 && !(yield* tryDelete);
        })
      );
      if (lost) {
        yield* removeLate(session);
      }
    });

  /** One compare-and-set of `batch` (empty: an idle check) on what is stored. */
  const attempt = (
    batch: readonly Pending[],
    end: End | undefined,
    write: string
  ) =>
    Effect.gen(function* attemptWrite() {
      const raw = yield* read;
      const found = parse(raw);
      const now = yield* Clock.currentTimeMillis;
      if (found.kind === "unknown") {
        return yield* Effect.fail(
          new Error(
            `${ctx.store.scope}/${key} holds something that is not a session`
          )
        );
      }
      if (found.kind === "gone") {
        yield* ctx.store.delete(key);
        entry.stored = null;
        return "again" as const;
      }
      if (found.kind !== "absent" && found.session.write === write) {
        // Stored by an earlier try whose answer was lost.
        return "stored" as const;
      }
      if (found.kind === "closing") {
        // Left by a predecessor, or by a close here whose delete failed.
        yield* finish(found.session, found.end);
        if (batch.length === 0) {
          return "none" as const;
        }
        if (entry.stored !== raw) {
          return "again" as const;
        }
        // Touches wait: their session replaces the emitted one.
      }
      // An idle check: nothing to end, or touched since.
      if (
        batch.length === 0 &&
        (found.kind === "absent" ||
          now - Math.min(found.session.last, now) < idleMillis)
      ) {
        return "none" as const;
      }
      const base =
        found.kind === "open"
          ? found.session
          : opened(batch[0]?.session ?? newIdent(key, now, entry.closing));
      let extended = base;
      for (const op of batch) {
        extended = touched(extended, op.touch);
      }
      const next: Stored =
        end === undefined
          ? { ...extended, phase: "open", write }
          : { ...extended, end, phase: "closing", write };
      const result = yield* ctx.store.swap(
        key,
        found.kind === "absent" ? undefined : raw,
        next
      );
      // A miss reads the store again rather than trust `current`, which iii may leave out.
      entry.stored = result.swapped ? next : undefined;
      return result.swapped ? ("stored" as const) : ("again" as const);
    });

  /** Write `batch` until it is stored, or drop it when it never can be. */
  const write = (batch: readonly Pending[], end: End | undefined) =>
    Effect.gen(function* writeBatch() {
      const id = newWriteId();
      for (;;) {
        const outcome = yield* persist(attempt(batch, end, id));
        if (outcome !== "again") {
          return outcome;
        }
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.failCause(cause)
          : Effect.as(
              ctx.report(entry, messageOf(Cause.squash(cause)), batch.length),
              "dropped" as const
            )
      )
    );

  /** What the stored value says the next touch joins, once nothing waits. */
  const settleNext = () => {
    if (entry.queue.length > 0) {
      return;
    }
    if (entry.stored === undefined) {
      entry.next = undefined;
      return;
    }
    const found = parse(entry.stored);
    if (found.kind === "open") {
      entry.next = identOf(found.session);
      entry.closing = undefined;
    } else if (found.kind === "absent" || found.kind === "closing") {
      entry.next = null;
    }
  };

  return Effect.gen(function* drain() {
    for (;;) {
      const batch = nextBatch(entry.queue);
      if (batch.length > 0) {
        const end = batch.at(-1)?.close === true ? "closed" : undefined;
        const outcome = yield* write(batch, end);
        entry.queue.splice(0, batch.length);
        ctx.dequeued(batch.length);
        const found = parse(entry.stored);
        if (outcome === "stored" && found.kind === "closing") {
          yield* finish(found.session, found.end);
        }
        settleNext();
      } else if (entry.expire) {
        entry.expire = false;
        const outcome = yield* write([], "idle");
        if (outcome === "dropped") {
          // Reported; left stored for the next start rather than reported again every check.
          entry.next = null;
          continue;
        }
        const found = parse(entry.stored);
        if (outcome === "stored" && found.kind === "closing") {
          yield* finish(found.session, found.end);
        }
        settleNext();
      } else {
        // Checked and cleared in one step: a touch queued after this starts a new lane.
        entry.running = false;
        ctx.settled(entry);
        return;
      }
    }
  }).pipe(
    Effect.onInterrupt(() =>
      Effect.sync(() => {
        entry.running = false;
      })
    )
  );
};
