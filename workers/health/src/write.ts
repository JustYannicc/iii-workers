// Writing into the store, for a push (health::ingest) and a pull (health::sync) alike: records
// become rows, the batch is one transaction, and a change is announced on health::on-changed.
import { Effect } from "effect";
import type { SqlClient } from "effect/sql";
import { call, EvlogLogger } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { changed, StoreUnavailable } from "./contracts.ts";
import type { HealthRecord, Ingested, Window } from "./contracts.ts";
import { toRows } from "./rows.ts";
import { settings } from "./settings.ts";
import { write } from "./store.ts";
import type { Written } from "./store.ts";

export interface Hand {
  readonly account: string;
  readonly complete?: readonly Window[] | undefined;
  readonly cursor?:
    | { readonly account: string; readonly value: string }
    | undefined;
  readonly provider: string;
  readonly records: readonly HealthRecord[];
}

/** The store failing, said as the layer's failure. */
export const unavailable = (error: { readonly message: string }) =>
  new StoreUnavailable({ reason: error.message });

/**
 * Tells observers what a write changed: kinds, days and cursors, never a value. It is a signal
 * of the moment: raised at most once, through the engine, and it may be lost; a failed raise
 * does not undo the write, and `health::changes::list` from `after` is the record.
 */
export const announce = (written: Written, provider: string) =>
  written.changed > 0 &&
  written.first !== undefined &&
  written.last !== undefined
    ? call(
        changed,
        {
          after: written.after,
          changed: written.changed,
          cursor: written.cursor,
          first: written.first,
          kinds: written.kinds,
          last: written.last,
          provider,
        },
        { dispatch: "remote" }
      ).pipe(
        Effect.asVoid,
        Effect.catch(({ code, message }) =>
          Effect.gen(function* notAnnounced() {
            const log = yield* EvlogLogger;
            log.set({ health: { on_changed: { code, raised: false } } });
            yield* Effect.logWarning(
              `health::on-changed was not raised (${code}): ${message}`
            );
          })
        )
      )
    : Effect.void;

/**
 * Keeps one batch and tells observers what changed. The announcement names kinds, days and
 * cursors, never a value; a failed announcement does not undo the write.
 */
export const keep = (hand: Hand) =>
  Effect.gen(function* keepRun() {
    const { time_zone } = yield* settings.get;
    const rows = toRows(hand.records, time_zone);
    const written = yield* write(
      {
        account: hand.account,
        complete: hand.complete,
        cursor: hand.cursor,
        provider: hand.provider,
        rows,
      },
      Date.now()
    ).pipe(Effect.mapError(unavailable));
    yield* announce(written, hand.provider);
    return {
      changed: written.changed,
      cursor: written.cursor,
      kinds: written.kinds,
      received: hand.records.length,
      refused: rows.refused,
    } satisfies Ingested & { kinds: readonly string[] };
  });

/** What a batch did, for the wide event: counts and kinds only. */
export const noteBatch = (
  what: string,
  provider: string,
  result: {
    changed: number;
    kinds: readonly string[];
    received: number;
    refused: readonly unknown[];
  }
) =>
  Effect.gen(function* noteBatchRun() {
    const log = yield* EvlogLogger;
    log.set({
      health: {
        [what]: {
          changed: result.changed,
          kinds: result.kinds.join(","),
          provider,
          received: result.received,
          refused: result.refused.length,
        },
      },
    });
  });

export type Needs = SqlClient.SqlClient | IIIWorker;
