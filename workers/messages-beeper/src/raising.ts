// The record in iii's state, and raising what waits in it one event at a time, the way the events
// rule of workers/watching/README.md bounds raising again. A try is claimed by compare-and-set
// immediately before that event's raise: two copies cannot both raise on the same count, since the
// second one's write conflicts and it raises nothing, and a look stopped in its middle leaves only
// the one claim in flight counted. Each write settles the raise before it and claims the next; the
// first also carries what the look took and gave up. A raise the engine refused never landed, so
// the next write gives its claim back; when that write does not land, the count stays one high. A
// count runs high, never low. A write that loses its compare, or fails, ends the run: what is left
// is the next look's, which reads the record again. Every write counts `seq` on, so a compare made
// against an older read never matches, even where the content came back the same.
import { Effect, Option, Schema, Struct } from "effect";
import { call } from "iii-effect";
import type { CallFailed } from "iii-effect/contract";
import { stateGet, stateSwap } from "iii-effect/state";
import { deliver } from "messages/backend";
import type { NotRaised, Refused } from "messages/backend";

import { claimOne, Followed, seqOf, settleOne } from "./followed.ts";
import type { FollowedRecord, Raised, WaitingEvent } from "./followed.ts";

/** Where the record is kept: this worker's own state scope, one key. */
const SCOPE = "messages-beeper";
const KEY = "events";
/** Codes with which the engine says a call never reached anyone. */
const REFUSED_BY_ENGINE = new Set(["function_not_found", "FORBIDDEN"]);

const encode = Schema.encodeSync(Followed);

/** The record as last read or written, and the value as stored, which a compare-and-set expects. */
export interface Current {
  readonly record: FollowedRecord;
  readonly stored: Schema.Json;
}

/**
 * Writes `next` as write number `seq` if the record is still `expected` (none: if there is none):
 * the record as written, or why it was not.
 */
const swap = (
  expected: Schema.Json | undefined,
  next: FollowedRecord,
  seq: number
) => {
  const record = { ...next, seq };
  const stored = encode(record);
  return call(stateSwap, {
    expected,
    key: KEY,
    scope: SCOPE,
    value: stored,
  }).pipe(
    Effect.map(({ swapped }) =>
      swapped
        ? { code: undefined, current: { record, stored } }
        : { code: "record_conflict" as const, current: undefined }
    ),
    Effect.catch(() =>
      Effect.succeed({ code: "record_failed" as const, current: undefined })
    )
  );
};

/**
 * The record, or how to start one: none is there yet, or what is there is not a record this worker
 * can read, and `restart` puts a starting point in its place by compare-and-set.
 */
export const readRecord = Effect.gen(function* reading() {
  // As stored, so a compare expects exactly what is there; state holds JSON only.
  const raw = yield* call(stateGet, { key: KEY, scope: SCOPE }).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Json))
  );
  if (raw === null) {
    return {
      found: "none" as const,
      restart: (start: FollowedRecord) => swap(undefined, start, 1),
    };
  }
  const decoded = Schema.decodeUnknownOption(Followed)(raw);
  if (Option.isNone(decoded)) {
    const before = Option.match(seqOf(raw), {
      onNone: () => 0,
      onSome: ({ seq }) => seq,
    });
    return {
      found: "unreadable" as const,
      restart: (start: FollowedRecord) => swap(raw, start, before + 1),
    };
  }
  return {
    current: { record: decoded.value, stored: raw },
    found: "record" as const,
  };
});

/** Whether two records hold the same, whatever their `seq`. */
const sameContent = (a: FollowedRecord, b: FollowedRecord) =>
  JSON.stringify(encode({ ...a, seq: 0 })) ===
  JSON.stringify(encode({ ...b, seq: 0 }));

/** Whether the engine took the event, surely did not, or may have. */
const outcomeOf = (failed: NotRaised | Refused | CallFailed): Raised => {
  if (failed._tag === "NotRaised") {
    return failed.landed === "no" ? "refused" : "unknown";
  }
  if (failed._tag === "Refused") {
    return "refused";
  }
  return REFUSED_BY_ENGINE.has(failed.code) ? "refused" : "unknown";
};

/** Hands the hub one event through the engine, so an answer means the engine took it. */
const raise = (each: WaitingEvent) =>
  call(
    deliver,
    { event: { ...Struct.omit(each, ["attempts"]), kind: "new" } },
    { dispatch: "remote" }
  ).pipe(
    Effect.match({
      onFailure: outcomeOf,
      onSuccess: (): Raised => "took",
    })
  );

/**
 * Raises the first `most` waiting events of `next`, in the record's order, one at a time; `current`
 * is the record as read. A failed raise leaves that event waiting and the run goes on to the next.
 */
export const raiseInTurn = (look: {
  readonly current: Current;
  readonly most: number;
  readonly next: FollowedRecord;
}) =>
  Effect.gen(function* raising() {
    const toRaise = look.next.waiting.slice(0, look.most);
    let { current } = look;
    let record = look.next;
    let writes = 0;
    let took = 0;
    let notRaised = false;
    let previous: { readonly id: string; readonly raised: Raised } | undefined;
    const ended = (
      stopped: "record_conflict" | "record_failed" | undefined
    ) => ({
      left: look.next.waiting.length - toRaise.length,
      notRaised,
      stopped,
      took,
      waiting: current.record.waiting.length,
      writes,
    });
    for (const target of [...toRaise, undefined]) {
      const settled =
        previous === undefined
          ? record
          : settleOne(record, previous.id, previous.raised);
      const wanted =
        target === undefined ? settled : claimOne(settled, target.event_id);
      if (!sameContent(wanted, current.record)) {
        const written = yield* swap(
          current.stored,
          wanted,
          current.record.seq + 1
        );
        if (written.current === undefined) {
          return ended(written.code);
        }
        ({ current } = written);
        writes += 1;
      }
      ({ record } = current);
      if (target === undefined) {
        break;
      }
      const raised = yield* raise(target);
      if (raised === "took") {
        took += 1;
      } else {
        notRaised = true;
      }
      previous = { id: target.event_id, raised };
    }
    return ended(undefined);
  });
