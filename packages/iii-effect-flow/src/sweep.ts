// The net: every record attended to on a timer, each on its own so one that fails is reported
// and the rest go on; sets finished, closed and deleted; ended records deleted after `keepEnded`;
// and, with `catchUp`, what the trigger missed. A record's timer sweeps just that record.
import { Clock, Duration, Effect, Option } from "effect";
import { failureKind } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import type { FlowOptions } from "./declare.ts";
import { millis } from "./runtime.ts";
import type { Runtime } from "./runtime.ts";
import type { makeSets } from "./sets.ts";

const PURGE_EVERY = 60 * 60 * 1000;
const KEEP_ENDED = "30 days";

export interface Swept {
  readonly looked: number;
  readonly unreadable: readonly string[];
  readonly failed: readonly string[];
  readonly started: number;
}

export const makeSweep = <D, S extends string, R>(
  rt: Runtime<D, R>,
  options: FlowOptions<D, S, R>,
  sets: ReturnType<typeof makeSets<D, S, R>>,
  start: (key: string, data: D) => Effect.Effect<boolean, unknown, R>
) => {
  const last = { catchUp: 0, purge: 0 };

  /** Start what the source has that the trigger missed, and move the cursor past it. */
  const catchUp = Effect.gen(function* catchUpOnce() {
    const poll = options.catchUp?.poll;
    if (poll === undefined) {
      return 0;
    }
    last.catchUp = yield* Clock.currentTimeMillis;
    const from = yield* rt.store.cursor;
    const found = yield* poll(Option.getOrUndefined(from));
    let started = 0;
    for (const item of found.items) {
      if (yield* start(item.key, item.data)) {
        started += 1;
      }
    }
    yield* rt.store.moveCursor(from, found.cursor);
    return started;
  });

  const keepMillis = Effect.gen(function* readKeep() {
    return millis(
      options.keepEnded === undefined ? KEEP_ENDED : yield* options.keepEnded
    );
  });

  /** Delete ended records older than `keepEnded`. A set's members go with their set. */
  const purge = (keep: number) =>
    Effect.gen(function* purgeEnded() {
      const now = yield* Clock.currentTimeMillis;
      last.purge = now;
      const { records } = yield* rt.store.listEnded;
      for (const record of records) {
        if (record.set === undefined && (record.endedAt ?? now) + keep < now) {
          yield* rt.store.removeEnded(record.key);
        }
      }
    });

  /** Attend to one moving record: what its timer calls. */
  const one = (key: string) =>
    Effect.gen(function* sweepOne() {
      const found = yield* rt.store.get(key);
      if (Option.isSome(found) && found.value.endedAt === undefined) {
        yield* rt.attend(found.value);
      }
    });

  const busy = { again: false, now: false };
  const quiet: Swept = { failed: [], looked: 0, started: 0, unreadable: [] };
  /**
   * Every record, one sweep at a time in this process. A sweep asked for while one runs (a tick,
   * the connection coming back) makes the running one go round again when it ends, rather than
   * being dropped: what changed meanwhile is looked at.
   */
  const all: Effect.Effect<Swept, unknown, R | IIIWorker> = Effect.suspend(
    () => {
      if (busy.now) {
        busy.again = true;
        return Effect.succeed(quiet);
      }
      busy.now = true;
      busy.again = false;
      const rounds: Effect.Effect<Swept, unknown, R | IIIWorker> =
        sweepAll.pipe(
          Effect.flatMap((swept) =>
            Effect.suspend(() => {
              if (!busy.again) {
                return Effect.succeed(swept);
              }
              busy.again = false;
              return rounds;
            })
          )
        );
      return rounds.pipe(
        Effect.ensuring(Effect.sync(() => (busy.now = false)))
      );
    }
  );

  const sweepAll = Effect.gen(function* sweepEverything() {
    const listed = yield* rt.store.listMoving;
    const failed: string[] = [];
    for (const record of listed.records) {
      // What a record needs inline (raising its question, its gate, its wait's time) is bounded:
      // a call that never answers holds up that record, not the sweep.
      yield* rt.attend(record).pipe(
        Effect.timeout(Duration.millis(rt.leaseMillis)),
        Effect.catchCause((cause) =>
          Effect.gen(function* reportOne() {
            failed.push(record.key);
            yield* Effect.logWarning(
              `${rt.id}: ${record.key} in ${record.stage}: ${failureKind(cause)}`
            );
          })
        )
      );
    }
    for (const key of listed.unreadable) {
      yield* Effect.logWarning(`${rt.id}: the record at ${key} cannot be read`);
    }
    const keep = yield* keepMillis.pipe(
      Effect.orElseSucceed(() => millis(KEEP_ENDED))
    );
    yield* sets.sweepSets(keep);
    const now = yield* Clock.currentTimeMillis;
    if (now - last.purge > Math.min(PURGE_EVERY, keep / 4)) {
      yield* purge(keep).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(`${rt.id}: purge: ${failureKind(cause)}`)
        )
      );
    }
    const every = millis(options.catchUp?.every ?? "5 minutes");
    const started =
      options.catchUp !== undefined && now - last.catchUp >= every
        ? yield* catchUp.pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning(
                `${rt.id}: catch-up: ${failureKind(cause)}`
              ).pipe(Effect.as(0))
            )
          )
        : 0;
    return {
      failed,
      looked: listed.records.length,
      started,
      unreadable: listed.unreadable,
    } satisfies Swept;
  });

  return { all, catchUp, one, purge };
};
