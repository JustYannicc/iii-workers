// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import { Effect, Layer } from "effect";
import { RateLimiter } from "effect/persistence";
import { layer, runMain, serve } from "iii-effect";
import * as RateLimiterStore from "iii-effect-adapters/rate-limiter-store";
import { layer as sqlClient } from "iii-effect-adapters/sql-client";

import manifest from "../package.json" with { type: "json" };
import { backfill, fillGapsNow } from "./backfill.ts";
import { bucketsFromEnvironment, databaseConnection } from "./environment.ts";
import { functions } from "./functions.ts";
import { historyLayer } from "./history-state.ts";
import { ownChatsFromEnvironment } from "./own.ts";
import { settings } from "./settings.ts";
import { sweep } from "./sweep.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "One door to a person's own chats on every network, with each network a backend behind it.",
  name: manifest.name,
  version: manifest.version,
});

// The pace of writes is counted in iii's state worker, so a restart does not reset it.
const pace = RateLimiter.layer.pipe(
  Layer.provide(RateLimiterStore.layer({ scope: "messages.pace" }))
);

// The message history, on the database worker's connection the hub's environment names. Its
// tables are made in the background, so the hub starts and serves without the database; once they
// exist and gaps wait, the backfill runs at once to read again what arrived meanwhile (history-state.ts).
const store = Layer.unwrap(
  databaseConnection.pipe(
    Effect.map((connection) =>
      sqlClient({
        connection,
        dialect: "postgres",
        statementTimeout: "30 seconds",
      })
    )
  )
);
const history = historyLayer(fillGapsNow).pipe(Layer.provideMerge(store));

// The hourly sweep of received files and the backfill of history run on iii's cron (sweep.ts,
// backfill.ts).
runMain(
  Layer.mergeAll(serve(...functions), sweep.layer, backfill.layer).pipe(
    Layer.provide(history),
    Layer.provide(pace),
    Layer.provide(ownChatsFromEnvironment),
    Layer.provide(bucketsFromEnvironment),
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
