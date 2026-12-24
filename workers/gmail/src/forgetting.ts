// What the worker keeps about scheduled sends and snoozes goes: all of an account's when the person
// removes it on Connections, and a finished one's after keepFinishedDays. First the wait is
// stopped, then the run's history goes, then the row, which is what says there is more to delete:
// cut short anywhere, the next look finds the row and goes on.
import { Effect, Schedule } from "effect";
import type { Owner } from "iii-effect-adapters/owner";
import { History } from "iii-effect-workflow";
import type { StepNames } from "iii-effect-workflow";
import type { CallFailed } from "iii-effect/contract";
import { forgetsRemoved } from "removed-accounts";
import type { Kept } from "removed-accounts";

import { onAccountRemoved } from "./contracts.ts";
import type { Scheduled } from "./scheduled-contracts.ts";
import * as scheduled from "./scheduled.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import type { Snoozed } from "./snooze-contracts.ts";
import * as snoozed from "./snooze.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** A row this young may still be getting its run (`create` writes the row first). */
const STARTING_MS = 60 * 1000;

const olderThan = (iso: string, ms: number) =>
  Date.now() - Date.parse(iso) > ms;

/**
 * Deletes the run's history and says whether it is gone. A run just stopped ends in a moment, so
 * it is given a few seconds; one that takes longer is left to the next look.
 */
const forgetRun = (executionId: string, steps: StepNames) =>
  History.use((history) =>
    history.forget(executionId, steps).pipe(
      Effect.repeat({
        schedule: Schedule.max([
          Schedule.spaced("200 millis"),
          Schedule.recurs(15),
        ]),
        until: (gone) => gone,
      })
    )
  );

const SEND_STEPS = {
  activities: ["claim", "send", "record"],
  clocks: ["send-at"],
};
const SNOOZE_STEPS = {
  activities: ["claim", "back", "record"],
  clocks: ["until"],
};

/** Since when nothing happens to a send any more; undefined while it waits or is being sent. */
const sendEnded = (row: Scheduled) => {
  if (row.finished_at !== undefined) {
    return row.finished_at;
  }
  // Left sending by an outage longer than the run's retries.
  const since = row.sending_since ?? row.send_at;
  return row.status === "sending" && olderThan(since, scheduled.STALE_MS)
    ? since
    : undefined;
};

/**
 * Deletes one send. One Gmail is being asked to send now stays, and is never said to be cancelled:
 * its run ends within a minute and records what became of it, and the next look deletes it then.
 */
const deleteSend = ({ id }: Scheduled) =>
  Effect.gen(function* deleteOneSend() {
    const { row } = yield* scheduled.rows.move(id, (each) =>
      each.status === "waiting"
        ? {
            ...each,
            finished_at: new Date().toISOString(),
            status: "cancelled",
          }
        : undefined
    );
    if (row === undefined || sendEnded(row) === undefined) {
      return;
    }
    const run = yield* scheduled.ScheduledSend.executionId(
      scheduled.payloadOf(row)
    );
    yield* scheduled.ScheduledSend.interrupt(run);
    if (yield* forgetRun(run, SEND_STEPS)) {
      yield* scheduled.rows.remove(id);
    }
  });

/** As `sendEnded`, for a snooze. */
const snoozeEnded = (row: Snoozed) => {
  if (row.finished_at !== undefined) {
    return row.finished_at;
  }
  return row.status === "returning" && olderThan(row.until, scheduled.STALE_MS)
    ? row.until
    : undefined;
};

/** Deletes one snooze. The conversation stays where it is: the account can no longer be asked. */
const deleteSnooze = ({ id }: Snoozed) =>
  Effect.gen(function* deleteOneSnooze() {
    const { row } = yield* snoozed.rows.move(id, (each) =>
      each.status === "waiting"
        ? {
            ...each,
            finished_at: new Date().toISOString(),
            status: "cancelled",
          }
        : undefined
    );
    if (row === undefined || snoozeEnded(row) === undefined) {
      return;
    }
    const run = yield* snoozed.Snooze.executionId(snoozed.payloadOf(row));
    yield* snoozed.Snooze.interrupt(run);
    if (yield* forgetRun(run, SNOOZE_STEPS)) {
      yield* snoozed.rows.remove(id);
    }
  });

/** One kind of row as something kept about accounts. */
const keptIn = <A, R1, R2>(
  entries: Effect.Effect<
    readonly { readonly owner: Owner | undefined; readonly row: A }[],
    CallFailed,
    R1
  >,
  begunAt: (row: A) => string,
  remove: (row: A) => Effect.Effect<void, CallFailed, R2>
): Kept<R1 | R2> => ({
  forget: ({ account_id }) =>
    Effect.gen(function* forgetRows() {
      for (const { owner, row } of yield* entries) {
        if (
          owner?.account_id === account_id &&
          olderThan(begunAt(row), STARTING_MS)
        ) {
          yield* remove(row);
        }
      }
    }),
  owners: entries.pipe(
    Effect.map((all) =>
      all.flatMap(({ owner }) => (owner === undefined ? [] : [owner]))
    )
  ),
});

/** Deletes what ended more than keepFinishedDays ago. */
const expire = Effect.gen(function* expireFinished() {
  const { keepFinishedDays } = yield* settings.get;
  const expired = (ended: string | undefined) =>
    ended !== undefined && olderThan(ended, keepFinishedDays * DAY_MS);
  for (const { row } of yield* scheduled.rows.entries) {
    if (expired(sendEnded(row))) {
      yield* deleteSend(row);
    }
  }
  for (const { row } of yield* snoozed.rows.entries) {
    if (expired(snoozeEnded(row))) {
      yield* deleteSnooze(row);
    }
  }
});

export const forgetting = forgetsRemoved({
  contract: onAccountRemoved,
  expire,
  kept: [
    keptIn(
      scheduled.rows.entries,
      ({ scheduled_at }) => scheduled_at,
      deleteSend
    ),
    keptIn(snoozed.rows.entries, ({ snoozed_at }) => snoozed_at, deleteSnooze),
  ],
  service: service.service,
});
