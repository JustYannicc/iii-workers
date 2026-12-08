/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Sending later: a durable workflow per scheduled send (iii-effect-workflow, journal in iii's
// state worker) that sleeps until send_at and then calls gmail::drafts::send. Each send's row in
// the state scope `gmail.scheduled` is what gmail::scheduled::list reads.
//
// What a send ends as: sent; gone when Gmail answers 404 (the person sent or deleted the draft by
// hand), which ends the run quietly; failed with Gmail's status on any other refusal, left listed.
// A lost answer (ServiceUnavailable, UnexpectedAnswer, a call that timed out) is asked again: a
// draft is consumed by sending it, so a second send never sends twice, and a 404 after a lost
// answer counts as sent.
import { Duration, Effect, Schema } from "effect";
import { Activity, DurableClock, Workflow } from "effect/workflow";
import { call, CallFailed, EvlogLogger, implement } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { sendDraft } from "./compose-contracts.ts";
import { draftThere, newDraft } from "./drafts.ts";
import { newId, rowsIn, timeOf, unavailable, untilTime } from "./rows.ts";
import {
  cancelScheduled,
  createScheduled,
  listScheduled,
  Scheduled,
  ScheduleNotFound,
} from "./scheduled-contracts.ts";

/** The scheduled sends' rows. */
const rows = rowsIn("gmail.scheduled", Scheduled);

/** Sends asked again after a lost answer, before the send counts as failed. */
const TRIES = 3;

const rowAt = rows.get;
const { put } = rows;

const Outcome = Schema.Struct({
  failure: Schema.optionalKey(Schema.String),
  gmail_status: Schema.optionalKey(Schema.Int),
  message_id: Schema.optionalKey(Schema.String),
  status: Schema.Literals(["sent", "gone", "failed"]),
});
type Outcome = typeof Outcome.Type;

const LOST = new Set(["ServiceUnavailable", "UnexpectedAnswer", "CallFailed"]);

/** Send the draft; a lost answer is asked again, and a 404 after one means it went out. */
const sendNow = (account: string, draftId: string) =>
  Effect.gen(function* send(): Effect.fn.Return<Outcome, never, IIIWorker> {
    let lost = false;
    for (let attempt = 1; ; attempt += 1) {
      const result = yield* Effect.result(
        call(sendDraft, { account, id: draftId })
      );
      if (result._tag === "Success") {
        return { message_id: result.success.id, status: "sent" };
      }
      const { failure } = result;
      if (failure._tag === "DraftNotFound") {
        return { status: lost ? "sent" : "gone" };
      }
      if (!LOST.has(failure._tag) || attempt >= TRIES) {
        return {
          failure: failure._tag,
          status: "failed",
          ...(failure._tag === "ServiceRefused"
            ? { gmail_status: failure.status }
            : {}),
        };
      }
      lost = true;
      yield* Effect.sleep(Duration.seconds(attempt));
    }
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
    const outcome = yield* Activity.make({
      execute: sendNow(payload.account, payload.draft_id),
      name: "send",
      success: Outcome,
    });
    yield* Activity.make({
      error: CallFailed,
      execute: rowAt(payload.id).pipe(
        Effect.flatMap((row) =>
          row._tag === "None"
            ? Effect.void
            : put({
                ...row.value,
                ...outcome,
                finished_at: new Date().toISOString(),
              })
        )
      ),
      name: "record",
    });
    return outcome.status;
  })
);

export const createScheduledLive = implement(createScheduled, (input) =>
  Effect.gen(function* create() {
    const log = yield* EvlogLogger;
    const sendAt = yield* timeOf("send_at", input.send_at);
    const { draft_id: given, send_at: _, ...compose } = input;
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
    yield* put(row).pipe(Effect.mapError(unavailable));
    yield* ScheduledSend.execute(
      {
        account: row.account,
        draft_id: row.draft_id,
        id: row.id,
        send_at: row.send_at,
      },
      { discard: true }
    );
    log.set({ gmail: { draft_id: draftId, scheduled_id: row.id } });
    return row;
  })
);

const OPEN = new Set(["waiting", "failed"]);

export const listScheduledLive = implement(listScheduled, (input) =>
  rows.list({ ...input, open: (row) => OPEN.has(row.status) }).pipe(
    Effect.map((found) => ({
      scheduled: found.toSorted((a, b) => a.send_at.localeCompare(b.send_at)),
    }))
  )
);

export const cancelScheduledLive = implement(cancelScheduled, ({ id }) =>
  Effect.gen(function* cancel() {
    const found = yield* rowAt(id).pipe(Effect.mapError(unavailable));
    if (found._tag === "None") {
      return yield* new ScheduleNotFound({ id });
    }
    const row = found.value;
    if (row.status !== "waiting") {
      return row;
    }
    const executionId = yield* ScheduledSend.executionId({
      account: row.account,
      draft_id: row.draft_id,
      id: row.id,
      send_at: row.send_at,
    });
    yield* ScheduledSend.interrupt(executionId);
    const cancelled: Scheduled = {
      ...row,
      finished_at: new Date().toISOString(),
      status: "cancelled",
    };
    yield* put(cancelled).pipe(Effect.mapError(unavailable));
    return cancelled;
  })
);
