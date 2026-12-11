// Where the index lives: a SQLite file on the worker's host, named by the environment and read
// once at start, not a setting (a setting can be changed by anyone who may call
// configuration::set, and this decides what the worker writes on its host).
//
// Why not iii's `database` worker: every statement and every row it answers is copied into the
// engine's traces (its query and execute functions keep payloads on), so each imported message
// and each search result would be there. The only way around it in `database` today is turning
// payloads off for its whole process, which hides every other caller's queries too: not this
// worker's call to make. `events` keeps its own SQLite file for the same kind of reason.
import path from "node:path";

import { Config, Context, Effect, Layer } from "effect";

import { openStore } from "./store.ts";
import type { Store } from "./store.ts";

export class Index extends Context.Service<Index, { readonly store: Store }>()(
  "chat-history/Index"
) {}

/** The index in `dataDir/index.sqlite`, the folder made if missing. */
export const indexAt = (dataDir: string) =>
  Layer.effect(
    Index,
    Effect.acquireRelease(
      Effect.sync(() => ({
        store: openStore(path.resolve(dataDir, "index.sqlite")),
      })),
      ({ store }) =>
        Effect.sync(() => {
          store.close();
        })
    )
  );

/** The data folder from CHAT_HISTORY_DATA_DIR, `data/chat-history` beside the worker unless set. */
export const indexLive = Layer.unwrap(
  Config.String("CHAT_HISTORY_DATA_DIR").pipe(
    Config.withDefault("data/chat-history"),
    Effect.map(indexAt),
    Effect.orDie
  )
);
