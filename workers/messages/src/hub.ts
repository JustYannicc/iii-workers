// The hub as it runs, short of its settings and its connection to the engine (index.ts adds
// them), so a test builds exactly what the worker builds. The message history is what the hub's
// environment says (environment.ts): on the connection MESSAGES_DATABASE names, its tables made in
// the background and its backfill on iii's cron; off when it names none, with nothing of it built:
// no SQL client, no tables, no cron trigger, and the backfill's function answering that the
// history is off.
import { Effect, Layer, Option } from "effect";
import { RateLimiter } from "effect/persistence";
import type { SqlClient } from "effect/sql";
import { implement, serve } from "iii-effect";
import * as RateLimiterStore from "iii-effect-adapters/rate-limiter-store";
import { layer as sqlClient } from "iii-effect-adapters/sql-client";

import { backfill, fillGapsNow } from "./backfill.ts";
import { bucketsFromEnvironment, databaseConnection } from "./environment.ts";
import { functions } from "./functions.ts";
import { historyLayer, historyOff, historyOffLayer } from "./history-state.ts";
import { knownLayer } from "./networks.ts";
import { ownChatsFromEnvironment } from "./own.ts";
import { sweep } from "./sweep.ts";

// The pace of writes is counted in iii's state worker, so a restart does not reset it.
const pace = RateLimiter.layer.pipe(
  Layer.provide(RateLimiterStore.layer({ scope: "messages.pace" }))
);

/**
 * The history on `connection` through `client`: its tables made in the background (once they
 * exist and gaps wait, the backfill runs at once, history-state.ts), its backfill on iii's cron.
 */
export const historyOn = <E, R>(
  connection: string,
  client: Layer.Layer<SqlClient.SqlClient, E, R>
) =>
  backfill.layer.pipe(
    Layer.provideMerge(historyLayer(connection, fillGapsNow)),
    Layer.provide(client)
  );

/** The history off: no trigger observes cron, and a call of the backfill answers that it is off. */
export const historyOffParts = serve(
  implement(backfill.spec, () => Effect.fail(historyOff()))
).pipe(Layer.provideMerge(historyOffLayer));

/** The history as MESSAGES_DATABASE says: on its connection, or off. */
export const historyFromEnvironment = Layer.unwrap(
  databaseConnection.pipe(
    Effect.map(
      Option.match({
        onNone: () => historyOffParts,
        onSome: (connection) =>
          historyOn(
            connection,
            sqlClient({
              connection,
              dialect: "postgres",
              statementTimeout: "30 seconds",
            })
          ),
      })
    )
  )
);

// The hourly sweep of received files and the backfill of history run on iii's cron (sweep.ts,
// backfill.ts).
const served = serve(...functions);
/** The hub with `given` in place of its functions, for a test of a write no backend carries yet. */
export const hubServing = (given: typeof served) =>
  Layer.mergeAll(given, sweep.layer).pipe(
    Layer.provide(historyFromEnvironment),
    Layer.provide(knownLayer),
    Layer.provide(pace),
    Layer.provide(ownChatsFromEnvironment),
    Layer.provide(bucketsFromEnvironment)
  );
export const hub = hubServing(served);
