// Each due event's raise attempts, kept with it in the record so that every copy of the worker, and
// every restart, sees the same total. A try is claimed by compare-and-set immediately before that
// event's raise: two copies cannot both raise on the same count, since the second one's write
// conflicts and it raises nothing, and a look stopped in its middle leaves at most the one raise or
// claim in flight counted. A claim whose answer is lost costs one try of that one event. A raise
// the engine refused never landed, so the next write gives its claim back; when that write does not
// land, the count stays one high. A count runs high, never low. At raise_attempts the event is
// given up for every copy.
import type { Followed, Pending } from "./changes.ts";

/** Raises of `pending` that may have landed, by any copy. */
export const attemptsOf = (pending: Pending) => pending.attempts ?? 0;

/** `pending` with its last claim given back: one attempt fewer. */
const takenBack = (pending: Pending): Pending => ({
  ...pending,
  attempts: Math.max(0, attemptsOf(pending) - 1),
});

/**
 * The record without the events whose attempts reached raise_attempts, and their ids. Writing it
 * takes them off the due list for good; the change they carried stays recorded as seen.
 */
export const withoutGivenUp = (
  record: Followed | undefined,
  raiseAttempts: number
) => {
  const givenUp = (record?.pending ?? [])
    .filter((pending) => attemptsOf(pending) >= raiseAttempts)
    .map(({ event_id }) => event_id);
  return {
    base:
      record === undefined || givenUp.length === 0
        ? record
        : {
            ...record,
            pending: record.pending.filter(
              ({ event_id }) => !givenUp.includes(event_id)
            ),
          },
    givenUp,
  };
};

/** The record with one attempt claimed on `eventId`, which is about to be raised. */
export const claimOne = (record: Followed, eventId: string): Followed => ({
  ...record,
  pending: record.pending.map((each) =>
    each.event_id === eventId
      ? { ...each, attempts: attemptsOf(each) + 1 }
      : each
  ),
});

/** How one raise went: it reached the engine, the engine refused it, or it may have landed. */
export type Raised = "delivered" | "refused" | "uncertain";

/**
 * The record after one raise: what reached the engine leaves the due list, a refused raise gives
 * its claim back, and a raise that may have landed keeps it.
 */
export const settleOne = (
  record: Followed,
  eventId: string,
  raised: Raised
): Followed => {
  if (raised === "uncertain") {
    return record;
  }
  return {
    ...record,
    pending:
      raised === "delivered"
        ? record.pending.filter(({ event_id }) => event_id !== eventId)
        : record.pending.map((each) =>
            each.event_id === eventId ? takenBack(each) : each
          ),
  };
};
