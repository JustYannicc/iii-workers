// A planned send or snooze whose run never began. `create` writes the row first and begins the run
// after it: a worker stopped in between leaves a row that says waiting and that nothing would ever
// bring about. Beginning a run twice is one run, so this may meet a `create` still at it.
import { Duration, Effect } from "effect";
import { History } from "iii-effect-workflow";

import type { Scheduled } from "./scheduled-contracts.ts";
import { raiseNotSent } from "./scheduled-tell.ts";
import * as scheduled from "./scheduled.ts";
import type { Snoozed } from "./snooze-contracts.ts";
import * as snoozed from "./snooze.ts";

/** A row this young may still be getting its run (`create` writes the row first). */
export const STARTING_MS = 60 * 1000;

const olderThan = (iso: string, ms: number) =>
  Date.now() - Date.parse(iso) > ms;

const hasBegun = (executionId: string) =>
  History.use((history) => history.hasBegun(executionId));

/**
 * Begins a waiting send's run. Not one whose time is long over: whoever scheduled it got no answer
 * and may have sent the mail since, so it is ended, unsent, and the person is told.
 */
export const beginSend = (found: Scheduled) =>
  Effect.gen(function* beginOneSend() {
    const payload = scheduled.payloadOf(found);
    const run = yield* scheduled.ScheduledSend.executionId(payload);
    if (yield* hasBegun(run)) {
      return;
    }
    if (!olderThan(found.send_at, scheduled.STALE_MS)) {
      yield* scheduled.ScheduledSend.execute(payload, { discard: true });
      return;
    }
    if (!olderThan(found.scheduled_at, STARTING_MS)) {
      return;
    }
    const { moved, row } = yield* scheduled.rows.move(found.id, (each) =>
      each.status === "waiting"
        ? {
            ...each,
            draft_unseen: true,
            failure: "NotBegun",
            finished_at: new Date().toISOString(),
            may_have_gone_out: false,
            status: "failed",
          }
        : undefined
    );
    if (moved && row !== undefined) {
      yield* raiseNotSent(row);
      yield* scheduled.tell(row.id, Duration.zero);
    }
  });

/** Begins a waiting snooze's run, however late: a conversation comes back rather than never. */
export const beginSnooze = (found: Snoozed) =>
  Effect.gen(function* beginOneSnooze() {
    // Not archived yet: its `create` may still be at it, and takes the row out if Gmail refuses.
    if (
      found.archived_at === undefined &&
      !olderThan(found.snoozed_at, STARTING_MS)
    ) {
      return;
    }
    const payload = snoozed.payloadOf(found);
    if (!(yield* hasBegun(yield* snoozed.Snooze.executionId(payload)))) {
      yield* snoozed.Snooze.execute(payload, { discard: true });
    }
  });
