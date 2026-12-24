/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Sending later: a durable workflow per scheduled send (iii-effect-workflow, journal in iii's
// state worker) that sleeps until send_at and then calls gmail::drafts::send. Each send's row in
// the state scope `gmail.scheduled` is what gmail::scheduled::list reads.
//
// What a send ends as: sent; gone when Gmail answers 404 (the person sent or deleted the draft by
// hand), which ends the run quietly; failed with Gmail's status on any other refusal, left listed.
// A lost answer (ServiceUnavailable, UnexpectedAnswer, a call that timed out) is asked again: a
// draft is consumed by sending it, so a second send never sends twice, and a 404 after a lost
// answer counts as sent. A name that is another Google account's by then sends nothing (whose.ts).
import { Duration, Effect, Schema } from "effect";
import { Activity, DurableClock, Workflow } from "effect/workflow";
import { call, CallFailed, EvlogLogger, implement } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { ownerOf } from "removed-accounts";

import { sendDraft } from "./compose-contracts.ts";
import { draftThere, newDraft } from "./drafts.ts";
import type { ScheduleJournal } from "./rows.ts";
import {
  newId,
  passing,
  rowsIn,
  throughOutage,
  timeOf,
  unavailable,
  untilTime,
} from "./rows.ts";
import {
  cancelScheduled,
  createScheduled,
  listScheduled,
  Scheduled,
  ScheduleNotFound,
} from "./scheduled-contracts.ts";
import { service } from "./service.ts";
import { stillOwned } from "./whose.ts";

/** The scheduled sends' rows. */
export const rows = rowsIn("gmail.scheduled", Scheduled);

/** Tries of one send, waiting 2, 4, 8 and 16 seconds between them: about half a minute. */
const TRIES = 5;

const Outcome = Schema.Struct({
  failure: Schema.optionalKey(Schema.String),
  gmail_status: Schema.optionalKey(Schema.Int),
  message_id: Schema.optionalKey(Schema.String),
  status: Schema.Literals(["sent", "gone", "failed"]),
});
type Outcome = typeof Outcome.Type;

/**
 * Send the draft. Each try is counted on the row before Gmail is asked, so a run replayed after a
 * crash knows an earlier try may have sent it: a 404 after any earlier try counts as sent.
 */
const sendNow = (payload: {
  readonly id: string;
  readonly account: string;
  readonly draft_id: string;
}) =>
  Effect.gen(function* send(): Effect.fn.Return<
    Outcome,
    CallFailed,
    IIIWorker | ScheduleJournal
  > {
    const owner = yield* rows.ownerOf(payload.id);
    for (let attempt = 1; ; attempt += 1) {
      // Before the try is counted: a try that never reached Gmail must not make a 404 mean sent.
      const whose = yield* Effect.result(stillOwned(owner, payload.account));
      if (whose._tag === "Failure") {
        if (passing(whose.failure) && attempt < TRIES) {
          yield* Effect.sleep(Duration.seconds(2 ** attempt));
          continue;
        }
        return { failure: whose.failure._tag, status: "failed" };
      }
      // Count the try on the row first, and only while it is still being sent: a row dismissed
      // meanwhile is left as the person left it, and nothing more is sent.
      let tried = 0;
      const { moved } = yield* rows.move(payload.id, (row) => {
        tried = row.send_attempts ?? 0;
        return row.status === "sending"
          ? { ...row, send_attempts: tried + 1 }
          : undefined;
      });
      if (!moved) {
        return { failure: "Dismissed", status: "failed" };
      }
      const result = yield* Effect.result(
        call(sendDraft, { account: payload.account, id: payload.draft_id })
      );
      if (result._tag === "Success") {
        return { message_id: result.success.id, status: "sent" };
      }
      const { failure } = result;
      if (failure._tag === "DraftNotFound") {
        return { status: tried > 0 ? "sent" : "gone" };
      }
      if (!passing(failure) || attempt >= TRIES) {
        return {
          failure: failure._tag,
          status: "failed",
          ...(failure._tag === "ServiceRefused"
            ? { gmail_status: failure.status }
            : {}),
        };
      }
      yield* Effect.sleep(Duration.seconds(2 ** attempt));
    }
  });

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
      execute: claim(payload.id).pipe(Effect.retry(throughOutage)),
      name: "claim",
      success: Schema.Literals(["go", "stop"]),
    });
    if (go === "stop") {
      return "cancelled";
    }
    const outcome = yield* Activity.make({
      error: CallFailed,
      execute: sendNow(payload).pipe(Effect.retry(throughOutage)),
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
        .pipe(Effect.retry(throughOutage), Effect.asVoid),
      name: "record",
    });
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
    const log = yield* EvlogLogger;
    const sendAt = yield* timeOf("send_at", input.send_at);
    const { draft_id: given, send_at: _, ...compose } = input;
    const owner = ownerOf(yield* service.find(input.account));
    if (given !== undefined) {
      yield* draftThere(input.account, given);
    }
    const draftId = given ?? (yield* newDraft(compose)).id;
    const row: Scheduled = {
      account: input.account,
      draft_id: draftId,
      id: newId(),
      scheduled_at: new Date().toISOString(),
      send_at: sendAt,
      status: "waiting",
    };
    // The row first: a send due at once records its outcome over it, never under it.
    yield* rows.put(row, owner).pipe(Effect.mapError(unavailable));
    yield* ScheduledSend.execute(payloadOf(row), { discard: true });
    log.set({ gmail: { draft_id: draftId, scheduled_id: row.id } });
    return row;
  })
);

const OPEN = new Set(["waiting", "sending", "failed"]);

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
  row.status === "waiting" || row.status === "failed" || stale(row);

export const cancelScheduledLive = implement(cancelScheduled, ({ id }) =>
  Effect.gen(function* cancel() {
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
    return row;
  })
);
