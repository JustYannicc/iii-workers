// The forecast's read in a thread of its own. One read replays weeks of
// minute readings: measured on 36 days of synthetic history it holds a
// thread for seconds, and on the worker's own thread that would stall the
// minute monitor and watch::status. The thread opens its own connection as
// the monitor's role, read-only by session default, reads once, answers once
// and is ended.
import type { MessagePort, Worker } from "node:worker_threads";

import { PgClient } from "@effect/sql-pg";
import { Effect, Redacted, References } from "effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { ForecastView } from "health-contract/forecast-view";
import { privateSql } from "iii-effect-adapters/private-sql";

import { published } from "./capacity-forecast.ts";
import type { ReadForecast } from "./capacity-forecast.ts";
import { WatchUnavailable } from "./failure.ts";
import { readProject } from "./queries.ts";

const ROLE = "watch-forecast";

const ThreadData = Schema.Struct({
  role: Schema.Literal(ROLE),
  database: Schema.String,
  teamSizes: Schema.Array(Schema.Int),
});
/** What a forecast thread is started with. */
export type ForecastData = typeof ThreadData.Type;

/** Whether `data` is what a forecast thread is started with. */
export const isForecastData = Schema.is(ThreadData);

const Reply = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), value: ForecastView }),
  Schema.Struct({ ok: Schema.Literal(false) }),
]);
type ThreadReply = typeof Reply.Type;
const decodeReply = Schema.decodeUnknownOption(Reply);

/** Starts the worker's own bundle again as a forecast thread. */
export type SpawnForecast = (data: ForecastData) => Worker;

/** The thread's side: one read, one reply carrying nothing of a failure. */
export const runForecastThread = (data: ForecastData, port: MessagePort) => {
  Effect.runFork(
    readProject({ teamSizes: data.teamSizes }).pipe(
      Effect.flatMap(published),
      Effect.provide(
        PgClient.layer({
          url: Redacted.make(data.database),
          connectTimeout: "5 seconds",
          maxConnections: 1,
          startupParameters: {
            default_transaction_read_only: "on",
            statement_timeout: "15000",
          },
        })
      ),
      privateSql,
      Effect.match({
        onFailure: (): ThreadReply => ({ ok: false }),
        onSuccess: (value): ThreadReply => ({ ok: true, value }),
      }),
      Effect.flatMap((reply) =>
        Effect.sync(() => {
          port.postMessage(reply);
        })
      ),
      Effect.provideService(References.CurrentLoggers, new Set())
    )
  );
};

const unavailable = () =>
  new WatchUnavailable({ message: "Projection unavailable" });

/**
 * The forecast read through a thread started for it. An interrupted read,
 * the handler's deadline included, ends the thread.
 */
export const threadRead =
  (database: Redacted.Redacted, spawn: SpawnForecast): ReadForecast<never> =>
  ({ teamSizes }) =>
    Effect.callback((resume) => {
      let settled = false;
      const settle = (
        result: Effect.Effect<typeof ForecastView.Type, WatchUnavailable>
      ) => {
        if (!settled) {
          settled = true;
          resume(result);
        }
      };
      let thread: Worker;
      try {
        thread = spawn({
          role: ROLE,
          database: Redacted.value(database),
          teamSizes: [...teamSizes],
        });
      } catch {
        settle(Effect.fail(unavailable()));
        return Effect.void;
      }
      const end = Effect.promise(async () => {
        await thread.terminate();
      });
      // A thread that answered is ended too, so none outlives its read.
      thread.once("message", (message: ThreadReply) => {
        const reply = Option.getOrUndefined(decodeReply(message));
        settle(
          (reply?.ok === true
            ? Effect.succeed(reply.value)
            : Effect.fail(unavailable())
          ).pipe(Effect.ensuring(end))
        );
      });
      thread.once("error", () => {
        settle(Effect.fail(unavailable()));
      });
      thread.once("exit", () => {
        settle(Effect.fail(unavailable()));
      });
      return end;
    });
