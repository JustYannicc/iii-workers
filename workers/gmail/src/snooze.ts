import { ServiceUnavailable } from "connect/contracts";
import { wasNotSent } from "connect/service";
// Snoozes: archive now, a durable workflow that sleeps until the time, then the conversation back
// in the inbox, unread. Rows in the state scope `gmail.snoozed` are what gmail::snoozed::list reads.
import { Duration, Effect, Schema } from "effect";
import { Activity, DurableClock, Workflow } from "effect/workflow";
import { call, CallFailed, EvlogLogger, implement, saidOnce } from "iii-effect";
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
import { STALE_MS } from "./scheduled.ts";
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
      // Not sent, or refused by Gmail (a 4xx other than 429): nothing was archived, so there is no snooze.
      // Anything else may have archived it: the row stays, failed, and a cancel puts it back.
      Effect.tapError((failure) =>
        (failure._tag === "OnlyDrafts" ||
        wasNotSent(failure) ||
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
    // From here on the conversation is one to put back, should the account be removed right now. A
    // mark that is not kept must not leave the conversation without its run.
    const made = yield* rows
      .move(row.id, (current) =>
        current.status === "waiting"
          ? { ...current, archived_at: new Date().toISOString() }
          : undefined
      )
      .pipe(
        Effect.map((marked) => marked.row ?? row),
        Effect.orElseSucceed(() => row)
      );
    yield* Snooze.execute(payloadOf(row), { discard: true });
    log.set({ gmail: { snooze_id: row.id, thread_id: row.thread_id } });
    return made;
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

/** Puts the conversation of a claimed snooze back in the inbox, under the name its account has now. */
const inInbox = (row: Snoozed, account: string) =>
  Effect.gen(function* backInTheInbox() {
    // Tidying up only: a run that wakes all the same finds the claim, and leaves it alone. So one
    // whose history cannot be read keeps no conversation out of the inbox.
    yield* Snooze.executionId(payloadOf(row)).pipe(
      Effect.flatMap(Snooze.interrupt),
      saidOnce(`stopping the run of snooze ${row.id}`, { say: "kind" })
    );
    const owner = yield* rows
      .ownerOf(row.id)
      .pipe(Effect.mapError(unavailable));
    yield* put(account, row.thread_id, {
      archive: false,
      read: false,
    }).pipe(
      askedOfOwner(owner, account),
      // Gmail no longer has the conversation: there is nothing to put back.
      Effect.catchIf(isGone, () => Effect.void)
    );
  });

/** Whether a row still being put back was left there by a run or a cancel that was cut short. */
export const isStuck = ({ returning_since: since, status }: Snoozed) =>
  status === "returning" &&
  (since === undefined || Date.now() - Date.parse(since) > STALE_MS);

/** Whether its conversation may still be archived: failed, or stuck and about to be found so. */
export const isNotPutBack = (row: Snoozed) =>
  row.status === "failed" || isStuck(row);

/** Something else has the conversation in hand this moment: to be looked at again. */
export class UnderWay extends Schema.TaggedError<UnderWay>()("UnderWay", {
  id: Schema.String,
}) {}

/** How long `create` may take to have the conversation archived; one that takes longer broke off. */
const CREATING_MS = 60 * 1000;

const isBeingCreated = (row: Snoozed) =>
  row.status === "waiting" &&
  row.archived_at === undefined &&
  Date.now() - Date.parse(row.snoozed_at) < CREATING_MS;

/**
 * Tries once to put one conversation back for an account that is about to go, unless it is back
 * already: one that failed or was left stuck too. Not one that its run or a cancel is putting back,
 * nor one still being created, whose conversation is archived only after its row is there: those
 * are UnderWay. `mine` holds the claims made here, by id, so that one whose end was not kept is
 * taken up again.
 */
export const putBackOnce = (
  id: string,
  account: string,
  mine: Map<string, string | undefined>
) =>
  Effect.gen(function* putBack() {
    let isNew = false;
    const { moved, row } = yield* rows.move(id, (each) => {
      isNew = isBeingCreated(each);
      const isLeft =
        isStuck(each) ||
        (each.status === "returning" &&
          // The run signs its own claim, which may be of the same moment.
          each.returning_by === "cancel" &&
          mine.has(id) &&
          mine.get(id) === each.returning_since);
      const claimed = isNew
        ? undefined
        : claimBack(isLeft ? { ...each, status: "failed" } : each);
      if (claimed !== undefined) {
        // Before it is stored: the answer to that may be lost, and the claim is made all the same.
        mine.set(id, claimed.returning_since);
      }
      return claimed;
    });
    if (isNew || (row?.status === "returning" && !moved)) {
      return yield* new UnderWay({ id });
    }
    if (row === undefined || !moved) {
      return;
    }
    yield* inInbox(row, account).pipe(
      Effect.tapError((failure) => endBack(id, notBack(failure))),
      // Cut short, nobody knows whether it is back: listed, and to be tried again.
      Effect.onInterrupt(() =>
        endBack(id, { failure: "OutcomeUnknown", status: "failed" }).pipe(
          Effect.ignore
        )
      )
    );
    yield* endBack(id, { status: "cancelled" });
  });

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
    yield* inInbox(row, row.account).pipe(
      // It stays archived, so its row stays listed and can be cancelled again.
      Effect.tapError((failure) => endBack(id, notBack(failure)))
    );
    const ended = yield* endBack(id, { status: "cancelled" });
    return ended.row ?? row;
  })
);
