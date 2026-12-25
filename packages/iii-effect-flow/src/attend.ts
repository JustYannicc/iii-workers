// What a record needs whenever anything looks at it (entering a stage, a sweep, a timer, a
// release): the one place every path goes through. It does the work, or arms a timer for when
// it will be due.
import { Clock, Effect, Option } from "effect";
import { failureKind } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { raise, remind } from "./ask.ts";
import { isAsk, isWait, isWork } from "./declare.ts";
import type { AskStage, WaitStage, WorkStage } from "./declare.ts";
import { dataOf, finish, holds, millis, move, same } from "./runtime.ts";
import type { Runtime } from "./runtime.ts";
import type { Stored } from "./store.ts";

/** Do what the record needs now, or arm a timer for when it will: the one place every path goes through. */
/** A record in a work stage: count it if it gave up, reopen it if its gate opened, else try it or wait. */
const attendWork = <D, R>(
  rt: Runtime<D, R>,
  record: Stored,
  stage: WorkStage<D, string, R>,
  now: number
) =>
  Effect.gen(function* attendWorkRecord() {
    if (record.failed !== undefined) {
      if (record.set !== undefined) {
        yield* rt.memberEnded(record.set, record.key);
      }
      return;
    }
    if (record.parked === true) {
      const open =
        stage.gate === undefined
          ? true
          : yield* stage.gate.pipe(Effect.orElseSucceed(() => false));
      if (!open) {
        return;
      }
      const reopened = yield* rt.store.update(
        record.key,
        same(record),
        (stored) => {
          const { parked: _parked, ...rest } = stored;
          return rest;
        }
      );
      if (Option.isSome(reopened)) {
        yield* rt.dispatch(reopened.value);
      }
      return;
    }
    if (holds(rt, record.lease, now)) {
      yield* rt.arm(record.key, record.lease?.until ?? now);
      return;
    }
    if (record.retryAt !== undefined && record.retryAt > now) {
      yield* rt.arm(record.key, record.retryAt);
      return;
    }
    yield* rt.dispatch(record);
  });

/** A record waiting for the person: make sure its question was handed to `askWith`, and the reminder goes when due. */
const attendAsk = <D, R>(
  rt: Runtime<D, R>,
  record: Stored,
  stage: AskStage<D, string, R>,
  now: number
) =>
  Effect.gen(function* attendAskRecord() {
    if (record.raised !== true) {
      yield* raise(rt, record, stage);
    }
    if (stage.remind === undefined || record.reminded === true) {
      return;
    }
    if (holds(rt, record.reminding, now)) {
      // Another process is sending it, or died sending it: look again when its claim runs out.
      yield* rt.arm(record.key, (record.reminding?.until ?? now) + 1);
      return;
    }
    const due = record.enteredAt + millis(yield* stage.remind.after);
    if (due > now) {
      yield* rt.arm(record.key, due);
    } else {
      // Sent in the background: a sweep does not wait for a notice; its claim keeps it to one sender.
      rt.fork(
        remind(rt, record, stage).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning(
              `${rt.id}: reminder for ${record.key}: ${failureKind(cause)}`
            )
          )
        )
      );
    }
  });

export const attend = <D, R>(
  rt: Runtime<D, R>,
  record: Stored
): Effect.Effect<void, unknown, R | IIIWorker> =>
  Effect.gen(function* attendRecord() {
    const stage = rt.stages[record.stage];
    const now = yield* Clock.currentTimeMillis;
    if (stage === undefined) {
      yield* Effect.logWarning(
        `${rt.id}: ${record.key} waits in "${record.stage}", which is no longer a stage`
      );
    } else if (stage === "end") {
      yield* finish(rt, record);
    } else if (isWork(stage)) {
      yield* attendWork(rt, record, stage, now);
    } else if (isAsk(stage)) {
      yield* attendAsk(rt, record, stage, now);
    } else if (isWait(stage)) {
      yield* attendWait(rt, record, stage, now);
    }
  });

/** A record waiting for its time: move it on when the time has come, else look again then. */
const attendWait = <D, R>(
  rt: Runtime<D, R>,
  record: Stored,
  stage: WaitStage<D, string, R>,
  now: number
) =>
  Effect.gen(function* attendWaitRecord() {
    const until = stage.until(
      yield* dataOf(rt, record),
      new Date(record.enteredAt)
    );
    const due = (until instanceof Date ? until : yield* until).getTime();
    yield* due > now
      ? rt.arm(record.key, due)
      : move(rt, record, { to: stage.to });
  });
