// A key's two records in `state` for changes(): where they are kept, how a look reads them (the
// due list first), and how it writes them, each by its own compare-and-set from what it last saw.
import { Effect, Option, Schema } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { stateGet, stateSwap } from "iii-effect/state";

import { readDue, readPlace } from "./changes-record.ts";
import type { Due, Place } from "./changes-record.ts";
import { PollFailed } from "./changes-shapes.ts";
import type { Owner } from "./owner.ts";

/** Where key `at`'s cursor is kept; its due list is beside it, at `<that>#due`. */
export const recordKeyOf = (key: string, at: string) =>
  at === "" ? key : `${key}/${at}`;
export const dueKeyOf = (recordKey: string) => `${recordKey}#due`;

// What `state::get` answered, as JSON: null when nothing is stored.
const asJson = Schema.decodeUnknownOption(Schema.Json);

/** A stored record decoded: `some(undefined)` when nothing is stored, none when it cannot be read. */
const recordIn = <A>(
  stored: Option.Option<Schema.Json>,
  decode: (json: Schema.Json) => Option.Option<A>
): Option.Option<A | undefined> =>
  stored.pipe(
    Option.flatMap((json): Option.Option<A | undefined> =>
      json === null ? Option.some(undefined) : decode(json)
    )
  );

/**
 * What a write by compare-and-set came to: written; lost, as another copy wrote the record since
 * this look last saw it; or failed, as state did not answer (the write may have landed).
 */
export type Written = "written" | "lost" | "failed";

type Write<A> = (next: A) => Effect.Effect<Written, never, IIIWorker>;

/** The second write only once the first was written; what the two came to. */
export const inTurn = <R>(
  first: Effect.Effect<Written, never, R>,
  second: Effect.Effect<Written, never, R>
) =>
  first.pipe(
    Effect.flatMap((written) =>
      written === "written" ? second : Effect.succeed(written)
    )
  );

/** What a look says of a write that was not written: another copy got there first, or state failed. */
export const unwrittenCode = (written: "lost" | "failed") =>
  written === "lost" ? ("another_copy" as const) : ("not_recorded" as const);

/** A key's records as a look found them, and how it writes them. */
export interface Records {
  readonly cursor: string | undefined;
  /** The account the cursor was read from, when a poll said. */
  readonly owner: Owner | undefined;
  readonly due: Due;
  /** Writes the due list, planned from the cursor as this look last wrote or read it. */
  readonly saveDue: Write<Due>;
  readonly savePlace: Write<Place>;
  /** A first look's due list, written before its cursor: planned from that cursor. */
  readonly startDue: Write<Due>;
}

/** What opening a key's records came to. */
export type Opened =
  | ({ readonly placeKey: string; readonly state: "open" } & Records)
  | { readonly placeKey: string; readonly state: "unreadable" | "stale" };

export const recordsIn = (scope: string) => {
  // A record read whole, as JSON (null when nothing is stored, None when it is not JSON); the
  // state call's failure a poll's.
  const read = (key: string) =>
    call(stateGet, { key, scope }).pipe(
      Effect.map(asJson),
      Effect.mapError(
        (failure) =>
          new PollFailed({ reason: `state did not answer: ${failure.message}` })
      )
    );

  // A record written by compare-and-set from what was last seen of it, saying whether it was.
  // Every write carries the record's version and one, so a record never returns to a value a
  // stalled copy read before (the due list's resting state included).
  const writer = (key: string, seen: Schema.Json, version: number) => {
    let current = seen;
    let at = version;
    return (next: Place | Due) => {
      const value = { ...next, version: at + 1 };
      return (
        current === null
          ? call(stateSwap, { key, scope, value })
          : call(stateSwap, { expected: current, key, scope, value })
      ).pipe(
        Effect.map(({ swapped }): Written => {
          if (swapped) {
            current = value;
            at += 1;
          }
          return swapped ? "written" : "lost";
        }),
        Effect.orElseSucceed((): Written => "failed")
      );
    };
  };

  /**
   * The key's two records, the due list read first. Unreadable when one cannot be read, or the
   * due list is missing beside a cursor: then the look stops until a person clears it, since
   * starting again from now would raise nothing for what it held. Stale when the due list was
   * planned from a newer cursor than this look read, which its own writes never leave: a reset
   * between the two reads, with another look starting again after it.
   */
  return (key: string, at: string) =>
    Effect.gen(function* openRecords() {
      const placeKey = recordKeyOf(key, at);
      const dueKey = dueKeyOf(placeKey);
      const storedDue = yield* read(dueKey);
      const storedPlace = yield* read(placeKey);
      const place = recordIn(storedPlace, readPlace);
      const owed = recordIn(storedDue, readDue);
      if (
        Option.isNone(place) ||
        Option.isNone(owed) ||
        Option.isNone(storedPlace) ||
        Option.isNone(storedDue) ||
        (place.value !== undefined && owed.value === undefined)
      ) {
        return { placeKey, state: "unreadable" } satisfies Opened;
      }
      const cursorVersion = place.value?.version ?? 0;
      const plannedFrom = owed.value?.cursor_version ?? 0;
      if (place.value !== undefined && plannedFrom > cursorVersion) {
        return { placeKey, state: "stale" } satisfies Opened;
      }
      // Every write of the due list says which cursor it was planned from.
      let from = cursorVersion;
      const writeDue = writer(
        dueKey,
        storedDue.value,
        owed.value?.version ?? 0
      );
      const writePlace = writer(placeKey, storedPlace.value, cursorVersion);
      return {
        cursor: place.value?.cursor,
        owner: place.value?.owner,
        // A due list planned from an older cursor (the cursor moved and the list was not emptied
        // after it) holds only what is behind this cursor: the look starts it afresh.
        due: plannedFrom === cursorVersion ? (owed.value ?? {}) : {},
        placeKey,
        // Read when it runs, not when it is built: after a cursor written in turn before it.
        saveDue: (next: Due) =>
          Effect.suspend(() => writeDue({ ...next, cursor_version: from })),
        savePlace: (next: Place) =>
          writePlace(next).pipe(
            Effect.tap((moved) =>
              Effect.sync(() => {
                if (moved === "written") {
                  from = cursorVersion + 1;
                }
              })
            )
          ),
        startDue: (next: Due) =>
          writeDue({ ...next, cursor_version: cursorVersion + 1 }),
        state: "open",
      } satisfies Opened;
    });
};
