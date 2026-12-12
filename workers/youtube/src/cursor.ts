// The poll's records behind the events: where they are read and moved (iii's state, unless a test
// stands in), the order a look writes them in, how often each event may be raised, and how long a
// video has waited for a channel that could not be read.
//
// Each account has two records. The cursor (`cursor/<account>`, up to about 500 KB) holds what was
// seen, and a version every write raises; the due list (`due/<account>`, about 50 bytes an event)
// holds what is to be raised again, with its tries, a sequence every write raises, and the version
// of the cursor it was last written beside. Every raise follows a claim on the due list alone, and
// the cursor is written once a look, so a look's claims never send the cursor. An event moves from
// new to due when it is claimed, before its raise, and from due to seen in the look's record, in
// this order:
//   1. a claim per raise, on the due list (the event joins it, or its tries go up by one);
//   2. the cursor, recording as seen what landed or left the due list;
//   3. the due list, without what landed or left it, and with refused raises' tries given back.
// Nothing joins the due list but by a claim, so the last write only takes away. A look stopped
// between any two leaves nothing lost and nothing raised unclaimed: what it claimed is on the due
// list, raised again by a later look within its tries, and what it did not claim is not seen.
// Stopped between 2 and 3, what it recorded as seen is still due: raised once more, or given up
// and said again, then dropped. A write that loses its compare (another copy moved the record)
// ends the look's writes, and the look never reads the records again. recordsFor says how each
// claim is tied to the cursor the look planned from. The due list is created before the cursor is
// first written beside it, so a cursor with a version that finds none was cleared by hand, and
// the look stops on it.
import { Context, Effect, Option, Schema } from "effect";
import { call, CallFailed } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { stateGet, stateSwap } from "iii-effect/state";

import { claimedOn, Due, NOTHING_DUE, Seen } from "./found.ts";
import type { Retry } from "./found.ts";

export const WATCH_SCOPE = "youtube.watch";

/** Where the poll's records are read and moved. */
export interface Records {
  /** The stored record as iii's state holds it, JSON; null when there is none. */
  readonly get: (
    key: string
  ) => Effect.Effect<Schema.Json, CallFailed, IIIWorker>;
  /** Moves a record from `expected` (absent when null) to `value`; false when it moved first. */
  readonly swap: (
    key: string,
    expected: Schema.Json,
    value: Seen | Due
  ) => Effect.Effect<boolean, CallFailed, IIIWorker>;
}

/** Where the poll's records are read and moved: iii's state, unless a test stands in. */
export const Cursors = Context.Reference<Records>("youtube/Cursors", {
  defaultValue: () => ({
    get: (key) =>
      call(stateGet, { key, scope: WATCH_SCOPE }).pipe(
        Effect.flatMap((stored) =>
          Schema.decodeUnknownEffect(Schema.Json)(stored).pipe(
            Effect.mapError(
              (issue) =>
                new CallFailed({
                  code: "invalid_output",
                  functionId: stateGet.id,
                  message: issue.message,
                })
            )
          )
        )
      ),
    swap: (key, expected, value) =>
      call(
        stateSwap,
        expected === null
          ? { key, scope: WATCH_SCOPE, value }
          : { expected, key, scope: WATCH_SCOPE, value }
      ).pipe(Effect.map(({ swapped }) => swapped)),
  }),
});

/**
 * A look's records: the cursor, then the due list. A cursor that has a version was written beside
 * a due list, which is created first and then always exists: one missing beside it was cleared by
 * hand, and the look stops on it as on a record that no longer reads.
 */
export const readRecords = (cursors: Records, label: string) =>
  Effect.gen(function* reading() {
    const cursorKey = `cursor/${label}`;
    const dueKey = `due/${label}`;
    const stored = yield* cursors.get(cursorKey);
    const storedDue = yield* cursors.get(dueKey);
    const seen = Schema.decodeUnknownOption(Seen)(stored);
    const due = Schema.decodeUnknownOption(Due)(storedDue);
    const dueGone =
      storedDue === null &&
      Option.isSome(seen) &&
      seen.value.version !== undefined;
    const [unreadable] = [
      ...(Option.isNone(seen) && stored !== null ? [cursorKey] : []),
      ...((Option.isNone(due) && storedDue !== null) || dueGone
        ? [dueKey]
        : []),
    ];
    return {
      cursor: { seen, stored },
      due: {
        record: Option.getOrElse(due, () => NOTHING_DUE),
        stored: storedDue,
      },
      unreadable,
    };
  });

/** What `readRecords` read. */
type Read = Effect.Success<ReturnType<typeof readRecords>>;

const sameDue = (a: readonly Retry[], b: readonly Retry[]) =>
  JSON.stringify(a) === JSON.stringify(b);

/**
 * One look's writes, in the order the header gives: `claim` before each raise, then `record`. Each
 * is a compare-and-set on what the look read or last wrote; once one does not hold, every later
 * one is false without being sent. `refusal` gives the message of a write iii's state refused
 * outright, if one was.
 *
 * Each claim is tied to the cursor the look planned from: the due list names the version of the
 * cursor it was last written beside, and a look whose cursor is older than that claims nothing.
 * An event leaves the due list only in a write after the cursor's write that records it as seen,
 * which names that cursor's version, so a copy that read the cursor, stalled, and then read the
 * list after another copy gave an event up (and emptied it) never takes that event for new. A
 * copy that read both and stalled loses its compare: the list's sequence grows on every write, so
 * it never holds the same value twice. A first look raises only what is due, and is not held to
 * the cursor it does not have.
 */
export const recordsFor = (input: {
  readonly cursors: Records;
  readonly label: string;
  readonly read: Read;
}) => {
  const cursorKey = `cursor/${input.label}`;
  const dueKey = `due/${input.label}`;
  const { cursor, due: read } = input.read;
  const version = Option.match(cursor.seen, {
    onNone: () => 0,
    onSome: (seen) => seen.version ?? 0,
  });
  let due = read.record.retry;
  let seq = read.record.seq ?? 0;
  let beside = read.record.cursor ?? 0;
  let expected = read.stored;
  // Written after this one's cursor: the list names a cursor newer than the one planned from.
  const stale = Option.isSome(cursor.seen) && beside > version;
  let holding = !stale;
  let refusal: string | undefined;
  const refused = (failure: CallFailed) =>
    Effect.sync(() => {
      refusal = failure.message;
      return false;
    });
  const write = (key: string, was: Schema.Json, value: Seen | Due) =>
    input.cursors.swap(key, was, value).pipe(
      Effect.catch(refused),
      Effect.map((took) => {
        holding = took;
        return took;
      })
    );
  const writeDue = (list: readonly Retry[], cursorAt: number) =>
    Effect.gen(function* dueWritten() {
      const value: Due = { cursor: cursorAt, retry: list, seq: seq + 1 };
      const took = yield* write(dueKey, expected, value);
      if (took) {
        due = list;
        seq += 1;
        beside = cursorAt;
        expected = value;
      }
      return took;
    });
  return {
    /** Whether the due list was written beside a cursor newer than the one the look read. */
    stale,
    /** Why iii's state refused one of the look's writes outright, if it did. */
    refusal: () => refusal,
    /** The due list as the look last wrote it, or read it. */
    due: () => due,
    /** 1. One more try of `entry`, taken on the due list; the raise follows only if it held. */
    claim: (entry: Retry) =>
      holding ? writeDue(claimedOn(due, entry), beside) : Effect.succeed(false),
    /** 2 and 3: the cursor (unless unchanged), then the due list as the look leaves it. */
    record: (now: {
      readonly cursor: Seen | undefined;
      readonly due: readonly Retry[];
    }) =>
      Effect.gen(function* recording() {
        const next = Math.max(version, beside) + 1;
        // The due list exists before the cursor is written beside it.
        if (holding && now.cursor !== undefined && expected === null) {
          yield* writeDue(due, beside);
        }
        const written = holding && now.cursor !== undefined;
        if (written && now.cursor !== undefined) {
          yield* write(cursorKey, cursor.stored, {
            ...now.cursor,
            version: next,
          });
        }
        if (holding && !sameDue(due, now.due)) {
          yield* writeDue(now.due, written ? next : beside);
        }
        return holding;
      }),
  };
};

// How many times one event is raised, or tried by raises that may have landed (raise.ts says
// which), before it is given up for good: off the due list, recorded as seen, and said as gave_up
// with its event_id. Each try is claimed on the due list right before its raise (raise.ts),
// so the count is the event's own in every copy and restart; a raise the engine refused before it
// reached anyone gets its try back in the look's record. Past three the store, or the subscriber,
// is not working, and more would only repeat it.
export const MOST_TRIES = 3;

/** What one copy of the worker keeps in memory, for every account it looks at. */
export interface CopyMemory {
  readonly waits: Map<string, Map<string, number>>;
}

/** A copy's memory, as it starts: a new process, or a second copy. */
export const newCopy = (): CopyMemory => ({ waits: new Map() });

const thisProcess = newCopy();

/** This copy's memory: this process's, unless a test stands in another copy or a restart. */
export const Copy = Context.Reference<CopyMemory>("youtube/Copy", {
  defaultValue: () => thisProcess,
});

// How many looks a video may wait for a channel that could not be read, when nothing else is
// left to raise it with (no details, its entry gone): the same three, after which it is counted
// on the wide event as not_raised and recorded as seen. Kept in this copy's memory.

/** One look's waiting, for one account: `may` counts a look, `keep` forgets what waits no more. */
export const waitingFor = (label: string, copy: CopyMemory) => {
  const { waits } = copy;
  const looks = waits.get(label) ?? new Map<string, number>();
  waits.set(label, looks);
  return {
    keep: (still: Iterable<string>) => {
      const kept = new Set(still);
      for (const id of looks.keys()) {
        if (!kept.has(id)) {
          looks.delete(id);
        }
      }
      if (looks.size === 0) {
        waits.delete(label);
      }
    },
    may: (id: string) => {
      const count = (looks.get(id) ?? 0) + 1;
      looks.set(id, count);
      return count <= MOST_TRIES;
    },
  };
};
