// The store as the search reads it: one read-only connection, opened the first time it is
// needed and once the recorder has created the file.
import { Config, Context, Effect, Layer } from "effect";

import { StoreUnavailable } from "./contracts.ts";
import { openForReading } from "./db.ts";
import { makeSearch } from "./search.ts";
import type { Search } from "./search.ts";

export interface OpenStore {
  readonly db: NonNullable<ReturnType<typeof openForReading>>;
  readonly search: Search;
}

export class Store extends Context.Service<
  Store,
  {
    /** The open store, or `StoreUnavailable` while there is none to read. */
    readonly open: Effect.Effect<OpenStore, StoreUnavailable>;
  }
>()("signalbox-events/Store") {}

/**
 * Where the store is kept: `EVENTS_DATA_DIR`, else `data/events` under the working directory
 * (the Compose project directory on a server). A matter of the machine, so it is not a setting.
 */
export const dataDir = Config.String("EVENTS_DATA_DIR").pipe(
  Config.withDefault("data/events")
);

// What `node:sqlite` throws when the database or a statement fails.
const SQLITE_ERRORS = new Set(["ERR_SQLITE_ERROR", "ERR_INVALID_STATE"]);

const isSqliteError = (error: unknown): error is Error & { code: string } =>
  error instanceof Error &&
  "code" in error &&
  typeof error.code === "string" &&
  SQLITE_ERRORS.has(error.code);

/**
 * Run `work` on the store. What SQLite throws is the store being unavailable; anything else is
 * a defect of this worker and stays one, so a bug is not reported as a broken file.
 */
export const reading = <A>(work: () => A): Effect.Effect<A, StoreUnavailable> =>
  Effect.suspend(() => {
    try {
      return Effect.succeed(work());
    } catch (error) {
      return isSqliteError(error)
        ? Effect.fail(
            new StoreUnavailable({
              reason: `the store could not be read: ${error.message}`,
            })
          )
        : Effect.die(error);
    }
  });

export const storeAt = (file: string): Layer.Layer<Store> =>
  Layer.effect(
    Store,
    Effect.gen(function* storeLayer() {
      let opened: OpenStore | undefined;
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          opened?.db.close();
        })
      );
      const open = Effect.suspend(() => {
        if (opened !== undefined) {
          return Effect.succeed(opened);
        }
        const db = openForReading(file);
        if (db === undefined) {
          return Effect.fail(
            new StoreUnavailable({
              reason:
                "no events are stored yet: the recorder has not created the store (events::status says what it is doing)",
            })
          );
        }
        // A file that opens and cannot be searched is closed again, not kept half open.
        return reading(() => {
          opened = { db, search: makeSearch(db) };
          return opened;
        }).pipe(
          Effect.tapError(() =>
            Effect.sync(() => {
              db.close();
            })
          )
        );
      });
      return { open };
    })
  );
