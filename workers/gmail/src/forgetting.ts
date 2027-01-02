// What the worker keeps about an account goes when the person removes it on Connections: where its
// mailbox was read to (events.ts), and its scheduled sends and snoozes. A finished one of those goes
// after keepFinishedDays too, a failed snooze aside. First the wait is stopped, then the run's
// history goes, then the row, which is what says there is more to delete: cut short anywhere, the
// next look finds the row and goes on.
import { fromConnect } from "connect/removal-costs";
import { onItsWay, Route } from "connect/tools";
import { Duration, Effect, Layer, Schedule } from "effect";
import { EvlogLogger, implement, saidOnce, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { isSameAccount } from "iii-effect-adapters/owner";
import type { Owner } from "iii-effect-adapters/owner";
import { History } from "iii-effect-workflow";
import type { StepNames } from "iii-effect-workflow";
import type { CallFailed } from "iii-effect/contract";
import { forgetsRemoved } from "removed-accounts";
import type { Kept } from "removed-accounts";

import { beforeAccountRemovalLive } from "./before-removal.ts";
import { beginSend, beginSnooze, STARTING_MS } from "./beginning.ts";
import { accountRemovalCosts, onAccountRemoved } from "./contracts.ts";
import { watchesKept } from "./events.ts";
import type { Scheduled } from "./scheduled-contracts.ts";
import { mayBeOut, STEPS } from "./scheduled-send.ts";
import { raiseNotSent } from "./scheduled-tell.ts";
import * as scheduled from "./scheduled.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import type { Snoozed } from "./snooze-contracts.ts";
import * as snoozed from "./snooze.ts";
import { threadWatching } from "./thread-watch.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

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
        while: (became) => became === "not_ended",
      }),
      Effect.map((became) => became === "gone")
    )
  );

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
    if (yield* forgetRun(run, STEPS)) {
      yield* scheduled.rows.remove(id);
    }
  });

/** What is done with one row by itself: a failure, a bad record's included, is said and holds up no other. */
const byItself = <E, R>(
  what: string,
  id: string,
  done: Effect.Effect<void, E, R>
) => done.pipe(saidOnce(`${what} ${id}`), Effect.asVoid);

/** Longer than any wait between two notices: after it, nobody gives the next one. */
const NOTICE_OVERDUE_MS = 1.5 * DAY_MS;

/** A send left in the middle of being sent, by an outage longer than its run's retries. */
const isCutShort = (row: Scheduled) =>
  row.status === "sending" && sendEnded(row) !== undefined;

/** Whether the next notice is not coming by itself: its run ended early, or never gave any. */
const isOverdue = ({ finished_at, noticed_at }: Scheduled) =>
  noticed_at === undefined
    ? finished_at !== undefined && olderThan(finished_at, scheduled.STALE_MS)
    : olderThan(noticed_at, NOTICE_OVERDUE_MS);

/**
 * Ends a send left in the middle of being sent, with no run that would: whether it went out is what
 * its row says, and the person is told from the next look on.
 */
const settleSending = (found: Scheduled) =>
  Effect.gen(function* settleCutShort() {
    const run = yield* scheduled.ScheduledSend.executionId(
      scheduled.payloadOf(found)
    );
    if (yield* History.use((history) => history.isRunning(run))) {
      return;
    }
    const route = yield* Route.pipe(
      onItsWay(service, found.account),
      // Swallowed on purpose: the send is over either way, and this only words what the person is told.
      Effect.orElseSucceed(() => "api" as const)
    );
    const { moved, row } = yield* scheduled.rows.move(found.id, (each) =>
      each.status === "sending" && each.sending_since === found.sending_since
        ? {
            ...each,
            // Nobody knows whether it was looked at before it was cut short.
            ...(route === "tools" && {
              by_tools: true,
              ...(!mayBeOut(each) && { draft_unseen: true }),
            }),
            failure: "OutcomeUnknown",
            finished_at: new Date().toISOString(),
            may_have_gone_out: mayBeOut(each),
            status: "failed",
          }
        : undefined
    );
    if (moved && row !== undefined) {
      yield* raiseNotSent(row);
    }
  });

/**
 * Sees to the sends: begins one whose run never began, ends one that was cut short, and gives the
 * notice nobody else gives. None is deleted before that, unless its account is removed.
 */
const seeToSends = Effect.gen(function* seeToAll() {
  const isToTell = yield* scheduled.toTell;
  for (const { row } of yield* scheduled.rows.entries) {
    if (row.status === "waiting") {
      yield* byItself("beginning scheduled send", row.id, beginSend(row));
    }
    if (isCutShort(row)) {
      yield* byItself("settling scheduled send", row.id, settleSending(row));
    }
    if (isToTell(row) && isOverdue(row)) {
      yield* byItself(
        "telling of scheduled send",
        row.id,
        scheduled.tell(row.id, Duration.zero).pipe(Effect.asVoid)
      );
    }
  }
});

/** A waiting snooze stopped; any other is left as it is. */
const stopWaiting = (row: Snoozed): Snoozed | undefined =>
  row.status === "waiting"
    ? { ...row, finished_at: new Date().toISOString(), status: "cancelled" }
    : undefined;

/**
 * Deletes one snooze, but not one being put back now, which ends by itself or is found stuck below.
 * The conversation stays where it is: the account can no longer be asked. Those that could be were
 * put back before it went (before-removal.ts).
 */
const deleteSnooze = ({ id }: Snoozed) =>
  Effect.gen(function* deleteOneSnooze() {
    const { row } = yield* snoozed.rows.move(id, stopWaiting);
    if (row?.finished_at === undefined) {
      return;
    }
    const run = yield* snoozed.Snooze.executionId(snoozed.payloadOf(row));
    yield* snoozed.Snooze.interrupt(run);
    if (yield* forgetRun(run, SNOOZE_STEPS)) {
      yield* snoozed.rows.remove(id);
    }
  });

/**
 * Finds a snooze stuck while it was put back: for more than ten minutes, with no run under way. Its
 * conversation may still be archived, so it becomes failed: listed, and to be cancelled again. One
 * whose time nobody noted (from a version before returning_since) is given its ten minutes from now.
 */
const settleReturning = (found: Snoozed) =>
  Effect.gen(function* settleStuck() {
    const since = found.returning_since;
    if (since !== undefined) {
      if (!olderThan(since, scheduled.STALE_MS)) {
        return;
      }
      const run = yield* snoozed.Snooze.executionId(snoozed.payloadOf(found));
      if (yield* History.use((history) => history.isRunning(run))) {
        return;
      }
    }
    // Compared with the row as it is stored: a run that ends it at this moment wins.
    yield* snoozed.rows.move(found.id, (row) => {
      if (row.status !== "returning" || row.returning_since !== since) {
        return;
      }
      const now = new Date().toISOString();
      return since === undefined
        ? { ...row, returning_since: now }
        : {
            ...row,
            failure: "OutcomeUnknown",
            finished_at: now,
            status: "failed",
          };
    });
  });

/** One kind of row as something kept about accounts. */
const keptIn = <A extends { readonly id: string }, E, R1, R2>(
  what: string,
  entries: Effect.Effect<
    readonly { readonly owner: Owner | undefined; readonly row: A }[],
    CallFailed,
    R1
  >,
  begunAt: (row: A) => string,
  remove: (row: A) => Effect.Effect<void, E, R2>
): Kept<R1 | R2> => ({
  forget: ({ account_id }) =>
    Effect.gen(function* forgetRows() {
      for (const { owner, row } of yield* entries) {
        if (
          owner?.account_id === account_id &&
          olderThan(begunAt(row), STARTING_MS)
        ) {
          yield* byItself(`deleting ${what}`, row.id, remove(row));
        }
      }
    }),
  owners: entries.pipe(
    Effect.map((all) =>
      all.flatMap(({ owner }) => (owner === undefined ? [] : [owner]))
    )
  ),
});

/**
 * Begins the snoozes whose run never began, settles the ones stuck while they were put back, sees
 * to the sends the person has to hear of,
 * then deletes what ended more than
 * keepFinishedDays ago, once that setting has been read: until then it is the default, which may be
 * shorter than what the person chose. A failed snooze stays: its row is the only sign that a
 * conversation may still be archived.
 */
const expire = Effect.gen(function* expireFinished() {
  const snoozes = yield* snoozed.rows.entries;
  for (const { row } of snoozes) {
    if (row.status === "returning") {
      yield* byItself("settling snooze", row.id, settleReturning(row));
    }
    if (row.status === "waiting") {
      yield* byItself("beginning snooze", row.id, beginSnooze(row));
    }
  }
  yield* seeToSends;
  if (!(yield* settings.loaded)) {
    return;
  }
  const isToTell = yield* scheduled.toTell;
  const { keepFinishedDays } = yield* settings.get;
  const expired = (ended: string | undefined) =>
    ended !== undefined && olderThan(ended, keepFinishedDays * DAY_MS);
  for (const { row } of yield* scheduled.rows.entries) {
    if (expired(row.finished_at) && !isToTell(row)) {
      yield* byItself("deleting scheduled send", row.id, deleteSend(row));
    }
  }
  for (const { row } of snoozes) {
    if (row.status !== "failed" && expired(row.finished_at)) {
      yield* byItself("deleting snooze", row.id, deleteSnooze(row));
    }
  }
});

type Entries<A> = readonly {
  readonly owner: Owner | undefined;
  readonly row: A;
}[];

/** How many of these rows are the account's. */
const countOf = (
  entries: Entries<unknown>,
  account: typeof accountRemovalCosts.input.Type
) =>
  entries.filter(
    ({ owner }) => owner !== undefined && isSameAccount(owner, account)
  ).length;

/**
 * How many of an account's rows wait; undefined when a waiting one does not say whose it is, since
 * it may be this account's, and then ends with it.
 */
const countWaiting = (
  entries: Entries<{ readonly status: string }>,
  account: typeof accountRemovalCosts.input.Type
) => {
  const waiting = entries.filter(({ row }) => row.status === "waiting");
  return waiting.some(({ owner }) => owner === undefined)
    ? undefined
    : countOf(waiting, account);
};

/** What `forgetting` would end for an account, before the person removes it. */
const accountRemovalCostsLive = implement(accountRemovalCosts, (account) =>
  Effect.gen(function* countWhatEnds() {
    yield* fromConnect;
    const sends = yield* scheduled.rows.entries;
    const snoozes = yield* snoozed.rows.entries;
    // By the kinds the service's description has words for (service.ts); one that cannot be
    // counted for sure is left out, and the dialog says so.
    const counted = {
      conversations: countWaiting(snoozes, account),
      mails: countWaiting(sends, account),
      // One that does not say whose it is stays listed whatever is removed, so it is not counted.
      not_put_back: countOf(
        snoozes.filter(({ row }) => snoozed.isNotPutBack(row)),
        account
      ),
      // Nobody tells the person of these once the account is gone. The same goes for an old row.
      untold: countOf(
        sends.filter(({ row }) => scheduled.isUntold(row) || isCutShort(row)),
        account
      ),
    };
    const counts = Object.fromEntries(
      Object.entries(counted).flatMap(([kind, count]) =>
        count === undefined ? [] : [[kind, count]]
      )
    );
    (yield* EvlogLogger).set({ removal_costs: counts });
    return { counts };
  })
);

// The rows need the workflow engine and the watches do not, so what all of it needs is said here.
const forgetsAccounts = forgetsRemoved<
  IIIWorker | Effect.Services<typeof expire>
>({
  contract: onAccountRemoved,
  expire,
  kept: [
    keptIn(
      "scheduled send",
      scheduled.rows.entries,
      ({ scheduled_at }) => scheduled_at,
      deleteSend
    ),
    keptIn(
      "snooze",
      snoozed.rows.entries,
      ({ snoozed_at }) => snoozed_at,
      deleteSnooze
    ),
    ...watchesKept,
    threadWatching.kept,
  ],
  service: service.service,
});

/** Deleting what is kept about removed accounts, and before that: saying what ends, and putting back. */
export const forgetting = Layer.mergeAll(
  forgetsAccounts,
  serve(accountRemovalCostsLive, beforeAccountRemovalLive)
);
