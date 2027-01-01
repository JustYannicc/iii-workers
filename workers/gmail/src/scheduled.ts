// Sending later: a durable workflow per scheduled send (iii-effect-workflow, journal in iii's
// state worker) that sleeps until send_at and then sends the draft, when it is still the one
// approved. Each send's row in the state scope `gmail.scheduled` is what gmail::scheduled::list
// reads.
//
// What a send ends as: sent; gone when Gmail answers 404 (the person sent or deleted the draft by
// hand), which ends the run quietly; changed when the draft is another than the one approved;
// failed on anything else, left listed, may_have_gone_out when nobody knows (scheduled-send.ts).
// Of changed and failed the person is told, again and again until a notice is known to have
// arrived. A name that is another Google account's by then sends nothing (whose.ts).
import { onItsWay } from "connect/tools";
import { Duration, Effect, Option, Schedule, Schema } from "effect";
import { Activity, DurableClock, Workflow } from "effect/workflow";
import {
  asUnit,
  CallFailed,
  EvlogLogger,
  implement,
  sayingChanges,
} from "iii-effect";
import { requirePersonApproval } from "person-approval";
import { ownerOf } from "removed-accounts";

import {
  createScheduled,
  describeCreateScheduled,
  scheduleLine,
} from "./draft-send-contracts.ts";
import { newId, timeOf, unavailable, untilTime } from "./rows.ts";
import {
  cancelScheduled,
  listScheduled,
  ScheduleNotFound,
} from "./scheduled-contracts.ts";
import type { Scheduled } from "./scheduled-contracts.ts";
import { Outcome, rows, sendNow, Waits } from "./scheduled-send.ts";
import { raiseNotSent, takeBackNotice, tellPerson } from "./scheduled-tell.ts";
import { gone } from "./send-approved.ts";
import { comparable } from "./send-by-tools.ts";
import { isStill } from "./sendable-now.ts";
import { service } from "./service.ts";
import { describing, takesAll } from "./takes.ts";

export { rows } from "./scheduled-send.ts";

/** Asks iii's state again until it answers: a run never ends with its row left behind. */
const untilBack = <A, E, R>(ask: Effect.Effect<A, E, R>) =>
  Waits.pipe(
    Effect.flatMap(({ state }) =>
      ask.pipe(
        sayingChanges("keeping a scheduled send in iii's state", {
          say: "kind",
        }),
        Effect.retry(Schedule.spaced(state))
      )
    )
  );

/** Move the waiting row to sending, unless a cancel moved it first. */
const claim = (id: string) =>
  rows
    .move(id, (row) =>
      row.status === "waiting"
        ? { ...row, sending_since: new Date().toISOString(), status: "sending" }
        : undefined
    )
    .pipe(
      // Moved now, or by this run before a crash: go. Anything else was cancelled or is gone.
      Effect.map(({ row }) => (row?.status === "sending" ? "go" : "stop"))
    );

/** A send that did not go out, and of which no notice is known to have reached the person. */
export const isUntold = (row: Scheduled) =>
  (row.status === "failed" || row.status === "changed") &&
  row.person_told !== true;

/** Which sends the person is still to be told of: until a notice arrived, or all were given. */
export const toTell = Waits.pipe(
  Effect.map(
    ({ notices }) =>
      (row: Scheduled) =>
        isUntold(row) && (row.notices ?? 0) < notices.length
  )
);

/**
 * The row while the person has to be told of it. Read each time, so that nothing is told of a send
 * the person dismissed or was told of.
 */
const untold = (id: string) =>
  Effect.gen(function* readUntold() {
    const isToTell = yield* toTell;
    const row = Option.getOrUndefined(yield* rows.get(id).pipe(untilBack));
    return row !== undefined && isToTell(row) ? row : undefined;
  });

/**
 * Tells the person once, and answers after how many milliseconds to tell them again; null when it
 * arrived or there is nothing to tell. A notice whose answer was lost is told again too: twice is
 * better than never.
 */
export const tell = Effect.fnUntraced(function* tell(
  id: string,
  wait: Duration.Duration
) {
  const row = yield* untold(id);
  if (row === undefined) {
    return null;
  }
  const answer = Option.getOrElse(yield* tellPerson(row), () => ({
    told: false as const,
    wait,
  }));
  const { row: after } = yield* rows
    .move(id, (each) => ({
      ...each,
      noticed_at: new Date().toISOString(),
      notices: (each.notices ?? 0) + 1,
      // Another notice of it may have arrived while this one was on its way.
      person_told: each.person_told === true || answer.told,
    }))
    .pipe(untilBack);
  if (after?.status === "cancelled") {
    // Dismissed while the notice was on its way.
    yield* takeBackNotice(id);
  }
  return answer.told ? null : Duration.toMillis(answer.wait);
});

export const ScheduledSend = Workflow.make("ScheduledSend", {
  error: CallFailed,
  idempotencyKey: ({ id }) => id,
  payload: {
    account: Schema.String,
    draft_id: Schema.String,
    id: Schema.String,
    send_at: Schema.String,
  },
  success: Schema.String,
});

export const ScheduledSendLive = ScheduledSend.toLayer((payload) =>
  Effect.gen(function* run() {
    // A replay keeps the first deadline, so recomputing the wait here changes nothing.
    yield* DurableClock.sleep({
      duration: Duration.millis(untilTime(payload.send_at)),
      name: "send-at",
    });
    const go = yield* Activity.make({
      error: CallFailed,
      execute: claim(payload.id).pipe(untilBack),
      name: "claim",
      success: Schema.Literals(["go", "stop"]),
    });
    if (go === "stop") {
      return "cancelled";
    }
    const outcome = yield* Activity.make({
      error: CallFailed,
      execute: sendNow(payload).pipe(untilBack),
      name: "send",
      success: Outcome,
    });
    // Only a row still sending takes the outcome, so a replayed record never undoes a dismissal.
    yield* Activity.make({
      error: CallFailed,
      execute: rows
        .move(payload.id, (row) =>
          row.status === "sending"
            ? { ...row, ...outcome, finished_at: new Date().toISOString() }
            : undefined
        )
        .pipe(untilBack, Effect.asVoid),
      name: "record",
    });
    yield* Activity.make({
      error: CallFailed,
      execute: untold(payload.id).pipe(
        Effect.flatMap((row) =>
          row === undefined ? Effect.void : raiseNotSent(row)
        )
      ),
      name: "raise",
    });
    const { notices } = yield* Waits;
    for (const [round, wait] of notices.entries()) {
      const next = yield* Activity.make({
        error: CallFailed,
        execute: tell(payload.id, wait).pipe(
          asUnit("gmail.scheduled.tell", { scheduled_id: payload.id })
        ),
        name: `tell-${round}`,
        success: Schema.NullOr(Schema.Finite),
      });
      if (next === null) {
        break;
      }
      yield* DurableClock.sleep({
        duration: Duration.millis(next),
        name: `tell-again-${round}`,
      });
    }
    return outcome.status;
  })
);

export const payloadOf = (row: Scheduled) => ({
  account: row.account,
  draft_id: row.draft_id,
  id: row.id,
  send_at: row.send_at,
});

export const createScheduledLive = implement(createScheduled, (input) =>
  Effect.gen(function* create() {
    yield* requirePersonApproval(createScheduled);
    yield* takesAll(createScheduled, input);
    yield* comparable(input.id).pipe(onItsWay(service, input.account));
    const log = yield* EvlogLogger;
    const sendAt = yield* timeOf("send_at", input.send_at);
    const { account, id: draftId } = input;
    const owner = ownerOf(yield* service.find(account));
    yield* isStill(account, draftId, { sendable: input }).pipe(
      Effect.mapError(gone(draftId))
    );
    const row: Scheduled = {
      account,
      draft_id: draftId,
      draft_message_id: input.message_id,
      id: newId(),
      scheduled_at: new Date().toISOString(),
      send_at: sendAt,
      send_at_given: input.send_at,
      status: "waiting",
    };
    // The row first: a send due at once records its outcome over it, never under it.
    yield* rows.put(row, owner).pipe(Effect.mapError(unavailable));
    yield* ScheduledSend.execute(payloadOf(row), { discard: true });
    log.set({ gmail: { draft_id: draftId, scheduled_id: row.id } });
    return row;
  })
);

export const describeCreateScheduledLive = describing(
  describeCreateScheduled,
  scheduleLine
);

const OPEN = new Set(["waiting", "sending", "failed", "changed"]);

export const listScheduledLive = implement(listScheduled, (input) =>
  rows.list({ ...input, open: (row) => OPEN.has(row.status) }).pipe(
    Effect.map((found) => ({
      scheduled: found.toSorted((a, b) => a.send_at.localeCompare(b.send_at)),
    }))
  )
);

// A send still sending this long after the run claimed it was left there by a state outage longer
// than the run's retries: it may or may not have gone out, and the person may dismiss it.
export const STALE_MS = 10 * 60 * 1000;

const stale = (row: Scheduled) =>
  row.status === "sending" &&
  Date.now() - Date.parse(row.sending_since ?? row.send_at) > STALE_MS;

const cancellable = (row: Scheduled) =>
  row.status === "waiting" ||
  row.status === "failed" ||
  row.status === "changed" ||
  stale(row);

export const cancelScheduledLive = implement(cancelScheduled, (input) =>
  Effect.gen(function* cancel() {
    yield* takesAll(cancelScheduled, input);
    const { id } = input;
    const before = yield* rows.get(id).pipe(Effect.mapError(unavailable));
    if (before._tag === "None") {
      return yield* new ScheduleNotFound({ id });
    }
    const { moved, row } = yield* rows
      .move(id, (each) =>
        cancellable(each)
          ? {
              ...each,
              finished_at: new Date().toISOString(),
              status: "cancelled",
            }
          : undefined
      )
      .pipe(Effect.mapError(unavailable));
    if (row === undefined) {
      return yield* new ScheduleNotFound({ id });
    }
    if (moved && before.value.status === "waiting") {
      yield* ScheduledSend.interrupt(
        yield* ScheduledSend.executionId(payloadOf(row))
      );
    }
    if (moved && before.value.status !== "waiting") {
      yield* takeBackNotice(id);
    }
    return row;
  })
);
