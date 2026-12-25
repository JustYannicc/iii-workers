// What the worker reads of the engine: one list call per kind, whatever the number of apps. Only
// the fields it uses are decoded; the rest of each entry is ignored.
import { Clock, Effect, Option, Schema } from "effect";
import { call, failureName } from "iii-effect";
import { defineFunction } from "iii-effect/contract";

import { PARTS } from "./parts.ts";

const optional = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(Schema.NullOr(schema));

const Listed = Schema.Struct({
  description: optional(Schema.String),
  function_id: Schema.String,
  metadata: optional(Schema.Record(Schema.String, Schema.Json)),
  namespace: optional(Schema.String),
  private: optional(Schema.Boolean),
  worker_name: optional(Schema.String),
});
export type ListedFunction = typeof Listed.Type;

const functionsList = defineFunction({
  description: "The functions on the engine, internal ones included.",
  id: "engine::functions::list",
  input: Schema.Struct({ include_internal: Schema.Boolean }),
  output: Schema.Struct({ functions: Schema.Array(Listed) }),
});

const Worker = Schema.Struct({
  connected_at_ms: optional(Schema.Finite),
  description: optional(Schema.String),
  name: Schema.String,
  namespace: optional(Schema.String),
  runtime: optional(Schema.String),
});
export type ListedWorker = typeof Worker.Type;

const workersList = defineFunction({
  description: "The workers connected to the engine.",
  id: "engine::workers::list",
  input: Schema.Struct({}),
  output: Schema.Struct({ workers: Schema.Array(Worker) }),
});

const Observer = Schema.Struct({
  args: optional(Schema.Json),
  filters: optional(Schema.Json),
  function_id: Schema.String,
  namespace: optional(Schema.String),
  state: optional(Schema.String),
  target: Schema.Struct({
    function_id: Schema.String,
    namespace: optional(Schema.String),
  }),
  worker: optional(Schema.Struct({ worker_name: optional(Schema.String) })),
});
export type ListedObserver = typeof Observer.Type;

const observersList = defineFunction({
  description: "Which function runs whenever another one runs.",
  id: "engine::observers::list",
  input: Schema.Struct({}),
  output: Schema.Struct({ observers: Schema.Array(Observer) }),
});

const Scheduled = Schema.Struct({
  enabled: optional(Schema.Boolean),
  expression: optional(Schema.String),
  name: optional(Schema.String),
  next_at: optional(Schema.Finite),
  origin: optional(Schema.String),
  // Absent for one that starts an agent, which runs no app's function.
  target: optional(
    Schema.Struct({
      function_id: optional(Schema.String),
      namespace: optional(Schema.String),
    })
  ),
  timezone: optional(Schema.String),
});
export type ListedSchedule = typeof Scheduled.Type;

const schedulesList = defineFunction({
  description: "Every schedule iii's cron worker runs, saved ones included.",
  id: "cron::schedules::list",
  input: Schema.Struct({}),
  output: Schema.Struct({ schedules: Schema.Array(Scheduled) }),
});

const skillsList = defineFunction({
  description: "The skills on the engine, with a description each.",
  id: "directory::skills::list",
  input: Schema.Struct({}),
  output: Schema.Struct({
    skills: Schema.Array(
      Schema.Struct({
        description: optional(Schema.String),
        id: Schema.String,
      })
    ),
  }),
});

const skillGet = defineFunction({
  description: "One skill's text.",
  id: "directory::skills::get",
  input: Schema.Struct({ id: Schema.String }),
  output: Schema.Struct({ body: Schema.String }),
});

/** The engine as it is now: everything the apps are described from. */
export interface Snapshot {
  readonly functions: readonly ListedFunction[];
  readonly workers: readonly ListedWorker[];
  readonly observers: readonly ListedObserver[];
  /** Absent when no cron worker here lists its schedules: they are then read from the observers. */
  readonly schedules: readonly ListedSchedule[] | undefined;
  /** What a worker's skill says it is for, by the worker's name. */
  readonly skills: ReadonlyMap<string, string>;
  /** When it was read, in epoch milliseconds. */
  readonly at: number;
}

/** How long another worker may take over a part the page can do without. */
const EXTRA = "600 millis";

const has = (functions: readonly ListedFunction[], id: string) =>
  functions.some((each) => each.function_id === id);

const readSchedules = call(schedulesList, {}, { timeout: EXTRA }).pipe(
  Effect.map(({ schedules }) => schedules),
  // A cron worker that is slow, or answers another shape: the observers say when, without names.
  Effect.tapError((failure) =>
    Effect.logDebug(
      `no schedules from the cron worker: ${failureName(failure)}`
    )
  ),
  Effect.option
);

const readSkills = call(skillsList, {}, { timeout: EXTRA }).pipe(
  Effect.map(
    ({ skills }) =>
      new Map(skills.map(({ description, id }) => [id, description ?? ""]))
  ),
  Effect.tapError((failure) =>
    Effect.logDebug(`no skill descriptions: ${failureName(failure)}`)
  ),
  Effect.orElseSucceed(() => new Map<string, string>())
);

/** Read the engine's three lists at once, then what iii's cron and directory workers add. */
export const readEngine = Effect.gen(function* readEngineNow() {
  const [{ functions }, { workers }, { observers }] = yield* Effect.all(
    [
      call(functionsList, { include_internal: true }),
      call(workersList, {}),
      call(observersList, {}),
    ],
    { concurrency: "unbounded" }
  );
  // Every skill is read from disk: only for an app nothing else describes.
  const undescribed = workers.some(
    ({ description, name }) =>
      !PARTS.has(name) && (description ?? "").trim() === ""
  );
  const [schedules, skills] = yield* Effect.all(
    [
      has(functions, schedulesList.id)
        ? readSchedules
        : Effect.succeed(Option.none()),
      undescribed && has(functions, skillsList.id)
        ? readSkills
        : Effect.succeed(new Map<string, string>()),
    ],
    { concurrency: "unbounded" }
  );
  const snapshot: Snapshot = {
    at: yield* Clock.currentTimeMillis,
    functions,
    observers,
    schedules: Option.getOrUndefined(schedules),
    skills,
    workers,
  };
  return snapshot;
});

/** A worker's instructions for agents, where iii's directory has its skill. */
export const readInstructions = (snapshot: Snapshot, worker: string) =>
  has(snapshot.functions, skillGet.id)
    ? call(skillGet, { id: worker }, { timeout: EXTRA }).pipe(
        Effect.map(({ body }): string | undefined => body.trim() || undefined),
        Effect.tapError((failure) =>
          Effect.logDebug(
            `no instructions for ${worker}: ${failureName(failure)}`
          )
        ),
        Effect.option,
        Effect.map(Option.getOrUndefined)
      )
    : Effect.succeed(undefined);
