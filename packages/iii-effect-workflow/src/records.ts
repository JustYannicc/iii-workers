// What the journal stores: one JSON object per record, one state scope per execution plus a
// small attention scope, and the codecs between those records and a workflow's own types.
import { Effect, Predicate, Schema } from "effect";
import type { Exit } from "effect";
import { Workflow } from "effect/workflow";

const WakeModeSchema = Schema.Literals(["automatic", "explicit"]);
/** Which wake asked for a run: only an explicit one replays a workflow suspended on its own failure. */
export type WakeMode = typeof WakeModeSchema.Type;

// `exec`: payload and result are encoded with the workflow's own schemas.
const ExecutionRecord = Schema.Struct({
  id: Schema.String,
  payload: Schema.Json,
  result: Schema.optionalKey(Schema.Json),
  workflow: Schema.String,
});
export type Execution = typeof ExecutionRecord.Type;

const AnyOrVoid = Schema.Union([Schema.Undefined, Schema.Any]);

// `act/<name>/<attempt>` and `def/<name>`. The exit's values are JSON already: `makeUnsafe`
// encoded them with the activity's or the deferred's schemas.
const StepRecord = Schema.Struct({
  exit: Schema.Exit(AnyOrVoid, AnyOrVoid, Schema.Defect()),
});
/** A recorded activity or deferred exit. */
export interface Step {
  readonly exit: Exit.Exit<unknown, unknown>;
}

// `run/<id>`: a run is in flight or a wake is requested. `failures` counts runs that ended
// without a result because the journal failed; `stuck` stops the sweep replaying it.
const RunRecord = Schema.Struct({
  error: Schema.optionalKey(Schema.String),
  failures: Schema.optionalKey(Schema.Int),
  id: Schema.String,
  kind: Schema.Literal("run"),
  mode: WakeModeSchema,
  stuck: Schema.optionalKey(Schema.Boolean),
  workflow: Schema.String,
});
export type RunRow = typeof RunRecord.Type;

// `clock/<id>/<name>`: a durable sleep that has not fired yet.
const ClockRecord = Schema.Struct({
  deferredName: Schema.String,
  id: Schema.String,
  kind: Schema.Literal("clock"),
  name: Schema.String,
  wakeUp: Schema.Finite,
  workflow: Schema.String,
});
export type ClockRow = typeof ClockRecord.Type;

// `parent/<child>/<parent>`: wake `parent`, an execution of `workflow`, when `child` completes.
const ParentRecord = Schema.Struct({
  child: Schema.String,
  kind: Schema.Literal("parent"),
  parent: Schema.String,
  workflow: Schema.String,
});
export type ParentRow = typeof ParentRecord.Type;

/** A kind of record and how it is written as JSON. */
export interface Table<A> {
  readonly codec: Schema.Codec<A, Schema.Json>;
}

/** Where one record lives: a scope (an execution's own, or the attention scope) and a key in it. */
export interface Slot {
  readonly scope: string;
  readonly key: string;
}

/** The record tables of a journal. Every journal stores these and nothing else. */
export const tables = {
  attention: {
    codec: Schema.toCodecJson(
      Schema.Union([RunRecord, ClockRecord, ParentRecord])
    ),
  },
  clocks: { codec: Schema.toCodecJson(ClockRecord) },
  executions: { codec: Schema.toCodecJson(ExecutionRecord) },
  parents: { codec: Schema.toCodecJson(ParentRecord) },
  runs: { codec: Schema.toCodecJson(RunRecord) },
  steps: { codec: Schema.toCodecJson(StepRecord) },
} satisfies Record<string, Table<unknown>>;
export type Tables = typeof tables;

/**
 * The slot of every record of the journal at `base`: an execution's records in `<base>/<id>`,
 * so one scope is one run's history, and what needs attention in `<base>.pending`.
 */
export const slotsOf = (base: string) => {
  const attention = `${base}.pending`;
  const ofExecution = (id: string) => `${base}/${id}`;
  return {
    activity: (id: string, name: string, attempt: number): Slot => ({
      key: `act/${name}/${attempt}`,
      scope: ofExecution(id),
    }),
    attention,
    clock: (id: string, name: string): Slot => ({
      key: `clock/${id}/${name}`,
      scope: attention,
    }),
    deferred: (id: string, name: string): Slot => ({
      key: `def/${name}`,
      scope: ofExecution(id),
    }),
    execution: (id: string): Slot => ({ key: "exec", scope: ofExecution(id) }),
    ofExecution,
    parent: (child: string, parent: string): Slot => ({
      key: `parent/${child}/${parent}`,
      scope: attention,
    }),
    run: (id: string): Slot => ({ key: `run/${id}`, scope: attention }),
  };
};
export type Slots = ReturnType<typeof slotsOf>;

const jsonCodec = (schema: Schema.Top) =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a workflow's schemas cross the wire as JSON and need no services, as WorkflowProxy assumes
  Schema.toCodecJson(schema) as unknown as Schema.Codec<unknown, Schema.Json>;

type ResultCodec = Schema.Codec<Workflow.Result<unknown, unknown>, Schema.Json>;

// Built once per workflow: `Workflow.Result` makes a new schema each call, which misses Effect's
// codec caches (77 µs an encode against 1.3 µs).
const resultCodecs = new WeakMap<Workflow.Any, ResultCodec>();

const resultCodec = (workflow: Workflow.Any) => {
  const cached = resultCodecs.get(workflow);
  if (cached !== undefined) {
    return cached;
  }
  const schema = Workflow.Result({
    error: workflow.errorSchema,
    success: workflow.successSchema,
  });
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the Result schema's type is fixed by its constructor; the workflow's schemas only erase it
  const codec = jsonCodec(schema) as ResultCodec;
  resultCodecs.set(workflow, codec);
  return codec;
};

/** Encode a workflow's payload with its own schema. A payload that breaks it is a defect. */
export const encodePayload = (workflow: Workflow.Any, payload: object) =>
  Effect.orDie(
    Schema.encodeUnknownEffect(jsonCodec(workflow.payloadSchema))(payload)
  );

/** Decode a stored payload with the workflow's schema. */
export const decodePayload = (workflow: Workflow.Any, payload: Schema.Json) =>
  Effect.orDie(
    Schema.decodeUnknownEffect(jsonCodec(workflow.payloadSchema))(payload)
  ).pipe(Effect.map((decoded) => decoded ?? {}));

/** Encode a run's result with the workflow's success and error schemas. */
export const encodeResult = (
  workflow: Workflow.Any,
  result: Workflow.Result<unknown, unknown>
) => Effect.orDie(Schema.encodeEffect(resultCodec(workflow))(result));

/** Decode a stored result. */
export const decodeResult = (workflow: Workflow.Any, result: Schema.Json) =>
  Effect.orDie(Schema.decodeEffect(resultCodec(workflow))(result));

const tagOf = (result: Schema.Json | undefined) =>
  Predicate.hasProperty(result, "_tag") ? result._tag : undefined;

/** Whether a stored result ends the execution: nothing replays it again. */
export const isComplete = (result: Schema.Json | undefined) =>
  tagOf(result) === "Complete";

/** Whether a stored result is the workflow's own `SuspendOnFailure`, which only `resume` replays. */
export const isFailedSuspension = (result: Schema.Json | undefined) =>
  tagOf(result) === "Suspended" &&
  Predicate.hasProperty(result, "failed") &&
  result.failed === true;
