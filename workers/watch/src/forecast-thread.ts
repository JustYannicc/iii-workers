// One thread and read-only connection per admitted plan. Only the
// scheduled monitor receives private evidence for its alarms.
import type { MessagePort, Worker } from "node:worker_threads";

import { PgClient } from "@effect/sql-pg";
import { Effect, Redacted, References } from "effect";
import type { Duration } from "effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { GaugeView } from "health-contract/gauges";
import { managedSession } from "iii-effect-adapters/managed-postgres";
import { postgresTransport } from "iii-effect-adapters/postgres-transport";
import { privateSql } from "iii-effect-adapters/private-sql";

import { published } from "./capacity-forecast.ts";
import type { ForecastRequest, ReadForecast } from "./capacity-forecast.ts";
import {
  WatchUnavailable,
  invalidCapture,
  isInvalidCapture,
} from "./failure.ts";
import { GaugePlanSchema } from "./gauge-reuse.ts";
import { admittedPlan, monitorPlan, MonitorReply } from "./monitor-plan.ts";
import type { MonitorRead } from "./monitor-plan.ts";
import { PlanTimeout } from "./planning-inputs.ts";
import { planBudgetMs } from "./planning-pressure.ts";
import { readGaugePlan, readGauges, readProject } from "./queries.ts";
import type { readSlot } from "./read-slot.ts";
import { ThreadForecast } from "./report.ts";
import type { Projection } from "./report.ts";
import { requireServing, StopFlag } from "./shutdown.ts";
import { PlanTooLarge, PlanningLimit } from "./stored-reading.ts";

export const planLimits = {
  maxOldGenerationSizeMb: 1280,
  maxYoungGenerationSizeMb: 32,
};

const ROLE = "watch-forecast";

const ThreadData = Schema.Union([
  Schema.Struct({
    role: Schema.Literal("watch-monitor"),
    database: Schema.String,
    stopping: Schema.optionalKey(StopFlag),
    limit: Schema.NullOr(Schema.Finite),
    through: Schema.Int,
    capture: Schema.NullOr(Schema.Int),
  }),
  Schema.Struct({
    role: Schema.Literal(ROLE),
    database: Schema.String,
    stopping: Schema.optionalKey(StopFlag),
    teamSizes: Schema.Array(Schema.Int),
    minimumMode: Schema.optionalKey(Schema.Literals(["only", "exhausted"])),
    admittedThrough: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  }),
  Schema.Struct({
    role: Schema.Literal("watch-gauges"),
    keep: Schema.optionalKey(Schema.Literal(true)),
    database: Schema.String,
    stopping: Schema.optionalKey(StopFlag),
  }),
]);
/** Private inputs for one planning thread. */
export type ForecastData = typeof ThreadData.Type;

/** Whether `data` is what a forecast thread is started with. */
export const isForecastData = Schema.is(ThreadData);

/** Starts the worker's own bundle again as a forecast thread. */
export type SpawnForecast = (data: ForecastData) => Worker;

// Keep the snapshot budget above both page and scheduled read limits.
export const planningDatabase = (
  url: Redacted.Redacted,
  stopping?: typeof StopFlag.Type
) => {
  const transport = postgresTransport(url, 30_000);
  return managedSession(PgClient, 30_000, {
    url,
    ...(stopping && {
      stream: () => {
        requireServing(stopping);
        return transport.stream();
      },
    }),
    connectTimeout: "5 seconds",
    startupParameters: {
      default_transaction_read_only: "on",
      statement_timeout: "15000",
      transaction_timeout: "30000",
    },
  });
};

/** What the thread hands out for a forecast: all it knows. The worker outside
 * knows what the asking page can show, and leaves out the rest. */
export const forecastAnswer = <E, R>(
  {
    admittedThrough,
    minimumMode,
    teamSizes,
  }: Omit<Extract<ForecastData, { role: "watch-forecast" }>, "database">,
  read: (input: ForecastRequest) => Effect.Effect<Projection, E, R>
) =>
  read({
    teamSizes,
    ...(minimumMode && { minimumMode }),
    ...(admittedThrough !== undefined && { admittedThrough }),
  }).pipe(
    Effect.flatMap((row) =>
      published(row, minimumMode !== undefined, true, true, false, true).pipe(
        Effect.map((view): typeof ThreadForecast.Type => ({
          ...view,
          stages: view.stages.map((stage, i) => ({
            ...stage,
            providers: stage.providers.map((provider, j) => {
              const cause = row.stages[i]?.providers[j]?.cause;
              return cause ? { ...provider, cause } : provider;
            }),
          })),
        }))
      )
    )
  );

/** The thread's side: one read, one reply carrying nothing of a failure. */
export const runForecastThread = (data: ForecastData, port: MessagePort) => {
  Effect.runFork(
    Effect.gen(function* readSnapshot() {
      if (data.role === "watch-monitor") {
        return yield* monitorPlan(data.limit, data);
      }
      if (data.role === "watch-gauges") {
        if (data.keep === true) {
          return yield* readGaugePlan;
        }
        return yield* readGauges;
      }
      return yield* forecastAnswer(data, readProject);
    }).pipe(
      Effect.provide(
        planningDatabase(Redacted.make(data.database), data.stopping)
      ),
      privateSql,
      Effect.match({
        onFailure: (failure) => {
          if (isInvalidCapture(failure)) {
            return { ok: false, reason: "invalid_watch_capture" };
          }
          if (failure instanceof PlanTimeout) {
            return { ok: false, reason: "timeout" };
          }
          return failure instanceof PlanTooLarge
            ? { ok: false, reason: "size_limit", limit: failure.limit }
            : { ok: false };
        },
        onSuccess: (value) => ({ ok: true, value }),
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
 * Wait for exit on every path, including a worker heap failure and an
 * interruption racing a successful reply. Only then may the slot reopen.
 */
const readOnThread = <A>(
  data: ForecastData,
  spawn: SpawnForecast,
  view: Schema.Codec<A, unknown>
) => {
  const decodeReply = Schema.decodeUnknownOption(
    Schema.Struct({
      ok: Schema.Literal(true),
      value: view,
    }),
    { onExcessProperty: "error" }
  );
  return Effect.suspend(() => {
    let thread: Worker | undefined;
    return Effect.callback<A, WatchUnavailable | PlanTooLarge | PlanTimeout>(
      (resume) => {
        try {
          thread = spawn(data);
        } catch {
          resume(Effect.fail(unavailable()));
          return;
        }
        thread.once(
          "message",
          (message: { readonly ok: boolean; readonly value?: A }) => {
            const failure = Option.getOrUndefined(decodeFailure(message));
            if (failure?.reason === "invalid_watch_capture") {
              resume(Effect.fail(invalidCapture()));
              return;
            }
            if (failure) {
              resume(
                Effect.fail(
                  failure.reason === "timeout"
                    ? new PlanTimeout()
                    : new PlanTooLarge(
                        failure.limit ? { limit: failure.limit } : {}
                      )
                )
              );
              return;
            }
            const reply = Option.getOrUndefined(decodeReply(message));
            resume(
              reply ? Effect.succeed(reply.value) : Effect.fail(unavailable())
            );
          }
        );
        thread.once("error", (error) => {
          if (
            error instanceof Error &&
            "code" in error &&
            error.code === "ERR_WORKER_OUT_OF_MEMORY"
          ) {
            resume(Effect.fail(new PlanTooLarge({ limit: "heap" })));
          } else {
            resume(Effect.fail(unavailable()));
          }
        });
        thread.once("exit", () => {
          resume(Effect.fail(unavailable()));
        });
      }
    ).pipe(
      Effect.ensuring(
        Effect.promise(async () => {
          await thread?.terminate();
        })
      )
    );
  });
};

const decodeFailure = Schema.decodeUnknownOption(
  Schema.Struct({
    ok: Schema.Literal(false),
    reason: Schema.Literals(["size_limit", "timeout", "invalid_watch_capture"]),
    limit: Schema.optional(PlanningLimit),
  })
);

export const monitorThread =
  (
    database: Redacted.Redacted,
    spawn: SpawnForecast,
    slot: ReturnType<typeof readSlot>,
    deadline: Duration.Input = planBudgetMs
  ): MonitorRead =>
  (limit, cutoff, observe) =>
    slot.monitor(
      admittedPlan(
        readOnThread(
          {
            role: "watch-monitor",
            database: Redacted.value(database),
            limit,
            through: cutoff.through,
            capture: cutoff.capture,
          },
          spawn,
          MonitorReply
        ).pipe(
          Effect.map((reply) => ({
            ...reply,
            breaches: new Set(reply.breaches),
          }))
        ),
        cutoff,
        deadline,
        observe
      )
    );

export const threadRead =
  (database: Redacted.Redacted, spawn: SpawnForecast): ReadForecast<never> =>
  ({ teamSizes, admittedThrough, minimumMode }) =>
    readOnThread(
      {
        role: ROLE,
        database: Redacted.value(database),
        teamSizes: [...teamSizes],
        ...(minimumMode && { minimumMode }),
        ...(admittedThrough !== undefined && { admittedThrough }),
      },
      spawn,
      ThreadForecast
    ).pipe(Effect.mapError(unavailable));

export const gaugeThread = (
  database: Redacted.Redacted,
  spawn: SpawnForecast
) =>
  readOnThread(
    { role: "watch-gauges", database: Redacted.value(database) },
    spawn,
    GaugeView
  ).pipe(
    Effect.mapError((failure) =>
      failure instanceof PlanTimeout ? failure : unavailable()
    )
  );

export const gaugePlanThread = (
  database: Redacted.Redacted,
  spawn: SpawnForecast
) =>
  readOnThread(
    { role: "watch-gauges", keep: true, database: Redacted.value(database) },
    spawn,
    GaugePlanSchema
  ).pipe(
    Effect.mapError((failure) =>
      failure instanceof PlanTimeout ? failure : unavailable()
    )
  );
