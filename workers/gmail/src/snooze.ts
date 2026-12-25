import { ServiceUnavailable } from "connect/contracts";
// Snoozes: archive now, a durable workflow that sleeps until the time, then the conversation back
// in the inbox, unread. Rows in the state scope `gmail.snoozed` are what gmail::snoozed::list reads.
import { Duration, Effect, Schema } from "effect";
import { Activity, DurableClock, Workflow } from "effect/workflow";
import { call, CallFailed, EvlogLogger, implement } from "iii-effect";
import { ownerOf } from "removed-accounts";

import { modifyThreads } from "./modify-contracts.ts";
import {
  newId,
  passing,
  rowsIn,
  throughGmail,
  throughOutage,
  timeOf,
  unavailable,
  untilTime,
} from "./rows.ts";
import { ScheduleNotFound } from "./scheduled-contracts.ts";
import { service } from "./service.ts";
import {
  cancelSnoozed,
  createSnoozed,
  listSnoozed,
  Snoozed,
} from "./snooze-contracts.ts";
import { takesAll } from "./takes.ts";
import { askedOfOwner } from "./whose.ts";

const SCOPE = "gmail.snoozed";
export const rows = rowsIn(SCOPE, Snoozed);

// Through the engine, as gmail::threads::modify: the workflow runs outside any one invocation.
const relabel = (
  account: string,
  threadId: string,
  change: { archive: boolean; read?: boolean }
) =>
  call(modifyThreads, { account, ids: [threadId], ...change }).pipe(
    Effect.flatMap(({ unknown: [failed] }) =>
      failed === undefined
        ? Effect.void
        : Effect.fail(
            new ServiceUnavailable({
              reason: `the conversation may not have changed: ${failed.failure}`,
              service: "gmail",
            })
          )
    )
  );

const unanswered = (failure: CallFailed) =>
  new ServiceUnavailable({
    reason: `gmail::threads::modify did not answer: ${failure.message}`,
    service: "gmail",
  });

const backInInbox = (account: string, threadId: string) =>
  relabel(account, threadId, { archive: false, read: false });

const Outcome = Schema.Struct({
  failure: Schema.optionalKey(Schema.String),
  gmail_status: Schema.optionalKey(Schema.Int),
  status: Schema.Literals(["back", "failed"]),
});

/** How a snooze ends whose conversation could not be put back. */
const notBack = (failure: {
  readonly _tag: string;
  readonly status?: number;
}) => {
  const ended = { failure: failure._tag, status: "failed" as const };
  return failure._tag === "ServiceRefused" && failure.status !== undefined
    ? { ...ended, gmail_status: failure.status }
    : ended;
};

export const Snooze = Workflow.make("Snooze", {
  error: CallFailed,
  idempotencyKey: ({ id }) => id,
  payload: {
    account: Schema.String,
    id: Schema.String,
    thread_id: Schema.String,
    until: Schema.String,
  },
  success: Schema.String,
});

export const SnoozeLive = Snooze.toLayer((payload) =>
  Effect.gen(function* run() {
    yield* DurableClock.sleep({
      duration: Duration.millis(untilTime(payload.until)),
      name: "until",
    });
    // The row moves waiting -> returning first, as a scheduled send's does: a snooze cancelled
    // meanwhile is left alone, and never put back a second time. One already returning is this
    // run's own claim, from a try before this one, unless a cancel put it there.
    const go = yield* Activity.make({
      error: CallFailed,
      execute: rows
        .move(payload.id, (row) =>
          row.status === "waiting"
            ? {
                ...row,
                returning_by: "run",
                returning_since: new Date().toISOString(),
                status: "returning",
              }
            : undefined
        )
        .pipe(
          Effect.retry(throughOutage),
          Effect.map(({ row }) =>
            row?.status === "returning" && row.returning_by !== "cancel"
              ? "go"
              : "stop"
          )
        ),
      name: "claim",
      success: Schema.Literals(["go", "stop"]),
    });
    if (go === "stop") {
      return "cancelled";
    }
    // Putting a conversation back is safe to repeat, so the activity retries on its own.
    const outcome = yield* Activity.make({
      execute: rows.ownerOf(payload.id).pipe(
        Effect.flatMap((owner) =>
          backInInbox(payload.account, payload.thread_id).pipe(
            askedOfOwner(owner, payload.account)
          )
        ),
        Effect.retry({ schedule: throughGmail, while: passing }),
        Effect.match({
          onFailure: notBack,
          onSuccess: () => ({ status: "back" as const }),
        })
      ),
      name: "back",
      success: Outcome,
    });
    yield* Activity.make({
      error: CallFailed,
      execute: rows
        .move(payload.id, (row) =>
          row.status === "returning"
            ? { ...row, ...outcome, finished_at: new Date().toISOString() }
            : undefined
        )
        .pipe(Effect.retry(throughOutage), Effect.asVoid),
      name: "record",
    });
    return outcome.status;
  })
);

export const payloadOf = (row: Snoozed) => ({
  account: row.account,
  id: row.id,
  thread_id: row.thread_id,
  until: row.until,
});

const put = (
  account: string,
  threadId: string,
  change: { archive: boolean; read?: boolean }
) =>
  relabel(account, threadId, change).pipe(
    Effect.catchTag("CallFailed", (failure) =>
      Effect.fail(unanswered(failure))
    ),
    // Archiving or putting back names no label, reports no spam and asks nothing that conflicts.
    Effect.catchTags({
      AsksFirst: Effect.die,
      ConflictingChanges: Effect.die,
      FieldNotTaken: Effect.die,
      LabelNotFound: Effect.die,
    })
  );

export const createSnoozedLive = implement(createSnoozed, (input) =>
  Effect.gen(function* create() {
    yield* takesAll(createSnoozed, input);
    const log = yield* EvlogLogger;
    const until = yield* timeOf("until", input.until);
    const owner = ownerOf(yield* service.find(input.account));
    const row: Snoozed = {
      account: input.account,
      id: newId(),
      snoozed_at: new Date().toISOString(),
      status: "waiting",
      thread_id: input.thread_id,
      until,
    };
    // The row first: a conversation is never archived without a snooze to bring it back.
    yield* rows.put(row, owner).pipe(Effect.mapError(unavailable));
    // No snooze without the conversation archived: a refused archive takes its row back out.
    yield* put(input.account, input.thread_id, { archive: true }).pipe(
      // Refused by Gmail (a 4xx other than 429): nothing was archived, so there is no snooze.
      // Anything else may have archived it: the row stays, failed, and a cancel puts it back.
      Effect.tapError((failure) =>
        (failure._tag === "OnlyDrafts" ||
        (failure._tag === "ServiceRefused" &&
          failure.status >= 400 &&
          failure.status < 500 &&
          failure.status !== 429)
          ? rows.remove(row.id)
          : rows
              .move(row.id, (current) =>
                current.status === "waiting"
                  ? {
                      ...current,
                      failure: failure._tag,
                      finished_at: new Date().toISOString(),
                      status: "failed",
                    }
                  : undefined
              )
              .pipe(Effect.asVoid)
        ).pipe(Effect.ignore)
      )
    );
    yield* Snooze.execute(payloadOf(row), { discard: true });
    log.set({ gmail: { snooze_id: row.id, thread_id: row.thread_id } });
    return row;
  })
);

const OPEN = new Set(["waiting", "failed"]);

export const listSnoozedLive = implement(listSnoozed, (input) =>
  rows.list({ ...input, open: (row) => OPEN.has(row.status) }).pipe(
    Effect.map((found) => ({
      snoozed: found.toSorted((a, b) => a.until.localeCompare(b.until)),
    }))
  )
);

/** Claim a snooze that waits or failed for being put back now, as its run does when it is due. */
const claimBack = (each: Snoozed): Snoozed | undefined => {
  if (each.status !== "waiting" && each.status !== "failed") {
    return undefined;
  }
  const {
    failure: _failure,
    finished_at: _at,
    gmail_status: _status,
    ...row
  } = each;
  return {
    ...row,
    returning_by: "cancel",
    returning_since: new Date().toISOString(),
    status: "returning",
  };
};

const isGone = (failure: { readonly _tag: string; readonly status?: number }) =>
  failure._tag === "ServiceRefused" && failure.status === 404;

/** Ends a snooze this cancel put back, or could not: a run that recorded its own end first wins. */
const endBack = (id: string, end: Partial<Snoozed>) =>
  rows
    .move(id, (each) =>
      each.status === "returning"
        ? { ...each, ...end, finished_at: new Date().toISOString() }
        : undefined
    )
    .pipe(Effect.mapError(unavailable));

export const cancelSnoozedLive = implement(cancelSnoozed, (input) =>
  Effect.gen(function* cancel() {
    yield* takesAll(cancelSnoozed, input);
    const { id } = input;
    // Said to be cancelled only once the conversation is back: cut short before, the row is found
    // as one stuck in returning and listed as failed (forgetting.ts).
    const { moved, row } = yield* rows
      .move(id, claimBack)
      .pipe(Effect.mapError(unavailable));
    if (row === undefined) {
      return yield* new ScheduleNotFound({ id });
    }
    if (!moved) {
      return row;
    }
    yield* Snooze.interrupt(yield* Snooze.executionId(payloadOf(row)));
    const owner = yield* rows.ownerOf(id).pipe(Effect.mapError(unavailable));
    yield* put(row.account, row.thread_id, {
      archive: false,
      read: false,
    }).pipe(
      askedOfOwner(owner, row.account),
      // Gmail no longer has the conversation: there is nothing to put back.
      Effect.catchIf(isGone, () => Effect.void),
      // It stays archived, so its row stays listed and can be cancelled again.
      Effect.tapError((failure) => endBack(id, notBack(failure)))
    );
    const ended = yield* endBack(id, { status: "cancelled" });
    return ended.row ?? row;
  })
);
