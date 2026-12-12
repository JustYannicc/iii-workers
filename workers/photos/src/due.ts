// photos::on-added under the repository's rule for events. An event's `event_id` is the photo's
// layer id, which depends only on the photo (a photo is added once). It waits on the due list of
// the library's record until a raise lands. Raises go out in batches: one compare-and-set counts
// a raise of each and marks it out, they are sent together, and one more records how each ended.
// So every copy of the worker and every restart sees the same count; a raise the engine refused
// (function_not_found, FORBIDDEN) never landed, and gives its count back. One that timed out, was
// interrupted, or landed and could not be recorded keeps it. At `raiseAttempts` the event is given
// up: off the due list for good, its photo recorded as seen, its event_id reported. Never while
// one of its raises is out, which a refusal could still give back, unless the copy that sent it
// stopped: its last raise was counted LEASE_MS ago (due-record.ts holds the record's changes).
import { Clock, Effect } from "effect";
import { call } from "iii-effect";

import { onAdded } from "./contracts.ts";
import { counted, noteAdded, put, settle } from "./due-record.ts";
import type { Event, Outcome } from "./due-record.ts";
import type { Route } from "./route.ts";
import { unwritten, update } from "./watch-record.ts";

/** Failures by which the engine refused a call before it reached the function: it never ran. */
const REFUSED = new Set(["function_not_found", "FORBIDDEN"]);

/** How long one raise may take before the engine answers TIMEOUT. */
const RAISE_TIMEOUT = "20 seconds";

/** How many events one batch counts, raises together and records. */
const BATCH = 25;

/**
 * What became of raising one due event: its raise; or none sent, as it was at raiseAttempts
 * (skipped), no longer due (gone: raised or given up meanwhile), or its count could not be
 * written (record_failed). One whose end could not be recorded is record_failed too, and stays
 * due with its raise counted.
 */
export type Raised = Outcome | "record_failed" | "skipped" | "gone";

/**
 * Raise one due event. Through the engine, never run in this process: an answer is then the
 * engine's, which tells observers itself; run here, the SDK tells them from a buffer it sends
 * after the call has answered, which a stop in between loses.
 */
export const raiseDue = (library: string, due: Event) =>
  call(
    onAdded,
    {
      added_by: due.added_by,
      at: due.at,
      event_id: due.event_id,
      library,
      photo_id: due.event_id,
      source: due.source,
    },
    { dispatch: "remote", timeout: RAISE_TIMEOUT }
  ).pipe(
    Effect.as<Outcome>("delivered"),
    Effect.catch(({ code }) =>
      Effect.succeed<Outcome>(REFUSED.has(code) ? "refused" : "uncertain")
    )
  );

/** What became of one event of a batch. */
const endOf = (
  id: string,
  state: {
    readonly due: ReadonlySet<string>;
    readonly outcomes: ReadonlyMap<string, Outcome>;
    readonly recorded: boolean;
  }
): Raised => {
  const outcome = state.outcomes.get(id);
  if (outcome === undefined) {
    return state.due.has(id) ? "skipped" : "gone";
  }
  return state.recorded ? outcome : "record_failed";
};

/** One batch of due events: counted, raised together, and their ends recorded. */
const raiseBatch = (
  route: Route,
  ids: readonly string[],
  raiseAttempts: number
) =>
  Effect.gen(function* raisedBatch() {
    // A count whose answer was lost is read back by `update`: it is sent when it is there.
    const reserved = yield* update(route, (current, now) =>
      counted(current, ids, raiseAttempts, now)
    );
    if (!reserved.recorded || reserved.result === undefined) {
      return ids.map((): Raised => "record_failed");
    }
    const { due, sent } = reserved.result;
    const outcomes = new Map(
      yield* Effect.all(
        sent.map((each) =>
          raiseDue(route.name, each).pipe(
            Effect.map((outcome): [string, Outcome] => [each.event_id, outcome])
          )
        ),
        { concurrency: "unbounded" }
      )
    );
    const ended =
      outcomes.size === 0
        ? { recorded: true }
        : yield* update(route, (current) => ({
            next: current === undefined ? undefined : settle(current, outcomes),
            result: true,
          }));
    return ids.map((id) =>
      endOf(id, {
        due,
        outcomes,
        recorded: ended.recorded,
      })
    );
  });

/** Raises the events in batches, one after another, and counts what became of them. */
export const raiseAll = (
  route: Route,
  ids: readonly string[],
  raiseAttempts: number
) =>
  Effect.all(
    Array.from({ length: Math.ceil(ids.length / BATCH) }, (_, n) =>
      raiseBatch(route, ids.slice(n * BATCH, (n + 1) * BATCH), raiseAttempts)
    )
  ).pipe(
    Effect.map((batches) => {
      const results = batches.flat();
      return {
        delivered: results.filter((each) => each === "delivered").length,
        recorded: !results.includes("record_failed"),
        sent: results.filter((each) => each !== "skipped" && each !== "gone")
          .length,
      };
    })
  );

/**
 * What became of photos::add's event, on its wide event: raised (by the add, or by a look
 * meanwhile); due (it did not land and waits for the watcher); due_full (the due list was at
 * maxDue, so it was raised once without waiting there: if it did not land, the first look after
 * the list drains finds the photo, unless 1,000 or more came meanwhile); record_failed (its record
 * could not be written: it may not be raised); timed_out (it did not finish within its time: due
 * if its record was written).
 */
export type AddCode =
  | "raised"
  | "due"
  | "due_full"
  | "record_failed"
  | "timed_out";

/** Notes a photo raised by photos::add without waiting on the due list. */
const noteRaised = (route: Route, photoId: string) =>
  update(route, (current) => {
    const base = current ?? unwritten;
    return {
      next: { ...base, added: noteAdded(base.added, [photoId]) },
      result: true,
    };
  });

/**
 * photos::add's event: put on the due list, then raised as any due event. One that did not land
 * stays due, and a look raises it again; one whose record could not be written is said so
 * (record_failed), since only then can it be lost.
 */
export const announceAdd = (
  route: Route,
  photoId: string,
  addedBy: string | null,
  limits: { readonly maxDue: number; readonly raiseAttempts: number }
) =>
  Effect.gen(function* announced() {
    const at = new Date(yield* Clock.currentTimeMillis).toISOString();
    const event: Event = {
      added_by: addedBy,
      at,
      event_id: photoId,
      source: "add",
    };
    const listed = yield* update(route, (current) =>
      put(current, event, limits.maxDue)
    );
    if (!listed.recorded || listed.result === "full") {
      if ((yield* raiseDue(route.name, event)) !== "delivered") {
        return listed.recorded ? "due_full" : "record_failed";
      }
      // Landed: noted, so no look raises it again (if the note fails, one may, once more).
      yield* noteRaised(route, photoId);
      return "raised";
    }
    // On the due list now: whatever became of this raise, it is raised until it lands.
    const [raised] = yield* raiseBatch(route, [photoId], limits.raiseAttempts);
    return raised === "delivered" || raised === "gone" ? "raised" : "due";
  });
