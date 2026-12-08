// Snoozes: archive now, a durable workflow that sleeps until the time, then the conversation back
// in the inbox, unread. Rows in the state scope `gmail.snoozed` are what gmail::snoozed::list reads.
import { Duration, Effect, Schema } from "effect";
import { Activity, DurableClock, Workflow } from "effect/workflow";
import { call, CallFailed, EvlogLogger, implement } from "iii-effect";
import { ServiceUnavailable } from "signalbox-connect/contracts";

import { modifyThreads } from "./modify-contracts.ts";
import {
  newId,
  passing,
  rowsIn,
  throughOutage,
  timeOf,
  unavailable,
  untilTime,
} from "./rows.ts";
import { ScheduleNotFound } from "./scheduled-contracts.ts";
import {
  cancelSnoozed,
  createSnoozed,
  listSnoozed,
  Snoozed,
} from "./snooze-contracts.ts";

const rows = rowsIn("gmail.snoozed", Snoozed);

// Through the engine, as gmail::threads::modify: the workflow runs outside any one invocation.
const relabel = (
  account: string,
  threadId: string,
  change: { archive: boolean; read?: boolean }
) => call(modifyThreads, { account, ids: [threadId], ...change });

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
    // Putting a conversation back is safe to repeat, so the activity retries on its own.
    const outcome = yield* Activity.make({
      execute: backInInbox(payload.account, payload.thread_id).pipe(
        Effect.retry({ schedule: throughOutage, while: passing }),
        Effect.match({
          onFailure: (failure) => ({
            failure: failure._tag,
            status: "failed" as const,
            ...(failure._tag === "ServiceRefused"
              ? { gmail_status: failure.status }
              : {}),
          }),
          onSuccess: () => ({ status: "back" as const }),
        })
      ),
      name: "back",
      success: Outcome,
    });
    // Only a row still waiting takes the outcome: a cancel that came first keeps its own.
    yield* Activity.make({
      error: CallFailed,
      execute: rows.get(payload.id).pipe(
        Effect.flatMap((row) =>
          row._tag === "None" || row.value.status !== "waiting"
            ? Effect.void
            : rows
                .swap(row.value, {
                  ...row.value,
                  ...outcome,
                  finished_at: new Date().toISOString(),
                })
                .pipe(Effect.asVoid)
        ),
        Effect.retry(throughOutage)
      ),
      name: "record",
    });
    return outcome.status;
  })
);

const payloadOf = (row: Snoozed) => ({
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
    // Archiving or putting back names no label and asks nothing that conflicts.
    Effect.catchTags({
      ConflictingChanges: Effect.die,
      LabelNotFound: Effect.die,
    })
  );

export const createSnoozedLive = implement(createSnoozed, (input) =>
  Effect.gen(function* create() {
    const log = yield* EvlogLogger;
    const until = yield* timeOf("until", input.until);
    const row: Snoozed = {
      account: input.account,
      id: newId(),
      snoozed_at: new Date().toISOString(),
      status: "waiting",
      thread_id: input.thread_id,
      until,
    };
    // The row first: a conversation is never archived without a snooze to bring it back.
    yield* rows.put(row).pipe(Effect.mapError(unavailable));
    yield* put(input.account, input.thread_id, { archive: true }).pipe(
      Effect.tapError((failure) =>
        rows
          .put({
            ...row,
            failure: failure._tag,
            finished_at: new Date().toISOString(),
            status: "failed",
          })
          .pipe(Effect.ignore)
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

export const cancelSnoozedLive = implement(cancelSnoozed, ({ id }) =>
  Effect.gen(function* cancel() {
    for (;;) {
      const found = yield* rows.get(id).pipe(Effect.mapError(unavailable));
      if (found._tag === "None") {
        return yield* new ScheduleNotFound({ id });
      }
      const row = found.value;
      if (row.status !== "waiting" && row.status !== "failed") {
        return row;
      }
      const cancelled: Snoozed = {
        ...row,
        finished_at: new Date().toISOString(),
        status: "cancelled",
      };
      if (yield* rows.swap(row, cancelled).pipe(Effect.mapError(unavailable))) {
        if (row.status === "waiting") {
          yield* Snooze.interrupt(yield* Snooze.executionId(payloadOf(row)));
        }
        // Back in the inbox either way: unsnoozing, or dismissing one that failed to come back.
        yield* put(row.account, row.thread_id, { archive: false, read: false });
        return cancelled;
      }
    }
  })
);
