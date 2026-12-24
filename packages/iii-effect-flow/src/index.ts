// An automation as a declared flow of stages: one record per thing it handles, in iii's `state`.
// See README.md. `defineFlow` checks the declaration and returns the flow's layer and the Effects
// a trigger calls to start records.
import {
  Clock,
  Context,
  Duration,
  Effect,
  Fiber,
  FiberSet,
  Layer,
  Option,
  Result,
  Schedule,
  Schema,
  Semaphore,
  Stream,
} from "effect";
import {
  call,
  CallFailed,
  defineFunction,
  implement,
  observe,
  reconnects,
  serve,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { cronForInterval, schedule } from "iii-effect-adapters/schedule";
import { makeStateJournal } from "iii-effect-workflow/journal";

import { answer } from "./ask.ts";
import { attend } from "./attend.ts";
import {
  checkDeclaration,
  diagram,
  isAsk,
  isWait,
  isWork,
  picture,
} from "./declare.ts";
import type { FlowOptions, Stage } from "./declare.ts";
import { messageOf, move, Outcome, TryInput } from "./runtime.ts";
import type { Runtime, StageSpec } from "./runtime.ts";
import { makeSets } from "./sets.ts";
import { makeStore } from "./store.ts";
import type { Stored } from "./store.ts";
import { makeSweep } from "./sweep.ts";
import { tryStage } from "./work.ts";

export { goto } from "./declare.ts";
export type {
  Answer,
  Asked,
  AskStage,
  WaitStage,
  Context as StageContext,
  FlowOptions,
  Found,
  Member,
  Next,
  Question,
  Stage,
  WorkStage,
} from "./declare.ts";

const asCallFailed = (functionId: string) => (error: unknown) =>
  error instanceof CallFailed
    ? error
    : new CallFailed({ code: "flow", functionId, message: String(error) });

const Summary = Schema.Struct({
  enteredAt: Schema.Finite,
  key: Schema.String,
  stage: Schema.String,
  visit: Schema.Int,
  waiting: Schema.String,
});

/** What a record is waiting for, in a word a list can show. */
const waitingOf = <D, R>(
  record: Stored,
  stage: Stage<D, string, R> | undefined
) => {
  if (record.endedAt !== undefined) {
    return "ended";
  }
  if (record.broken !== undefined) {
    return "unreadable";
  }
  if (record.failed !== undefined) {
    return "failed";
  }
  if (record.parked === true) {
    return "parked";
  }
  if (stage === undefined) {
    return "stranded";
  }
  if (isWork(stage)) {
    return record.retryAt === undefined ? "work" : "retry";
  }
  return isWait(stage) ? "time" : "person";
};

/** A try's call under way: its fiber, and a record to dispatch again when it ends. */
interface Dispatch {
  fiber?: Fiber.Fiber<unknown, unknown>;
  again?: Stored;
}

export const defineFlow = <D, const S extends string, R>(
  options: FlowOptions<D, S, R>
) => {
  const { id } = options;
  const stages = options.stages as Readonly<
    Record<string, Stage<D, string, R>>
  >;
  checkDeclaration(id, options.start, stages);
  if (
    options.askWith === undefined &&
    Object.values(stages).some((stage) => isAsk(stage))
  ) {
    throw new Error(
      `${id}: a stage asks the person, and the flow has no askWith to reach them`
    );
  }
  const version = options.version ?? 1;
  const codec = Schema.toCodecJson(options.data);
  const fn = (name: string, description: string) => ({
    description: `${options.description}: ${description}`,
    id: `${id}::${name}`,
  });
  const stageSpecs: Record<string, StageSpec> = {};
  for (const [name, stage] of Object.entries(stages)) {
    if (isWork(stage)) {
      stageSpecs[name] = defineFunction({
        ...fn(name, `one try of "${stage.label}"`),
        internal: true,
        error: CallFailed,
        input: TryInput,
        output: Outcome,
      });
    }
  }
  const answerSpec = defineFunction({
    internal: true,
    ...fn(
      "answer",
      "the person's answer to a question it asked, sent by whatever askWith handed the question to."
    ),
    error: CallFailed,
    input: Schema.Struct({
      choice: Schema.String,
      key: Schema.String,
      text: Schema.optionalKey(Schema.String),
    }),
    output: Outcome,
  });
  const sweepSpec = defineFunction({
    internal: true,
    ...fn(
      "sweep",
      "looks at one record (`key`) or every record: work a crash left, reminders due, parked work whose gate is open, sets to close."
    ),
    error: CallFailed,
    input: Schema.Struct({ key: Schema.optionalKey(Schema.String) }),
    output: Schema.Struct({
      failed: Schema.Array(Schema.String),
      looked: Schema.Int,
      started: Schema.Int,
      unreadable: Schema.Array(Schema.String),
    }),
  });
  const releaseSpec = defineFunction({
    ...fn(
      "release",
      "looks at every record now, ignoring what it is called with: what `releaseOn` observes a source with."
    ),
    error: CallFailed,
    input: Schema.Unknown,
    internal: true,
    output: Schema.Struct({ looked: Schema.Int }),
    takesMore: "It is called with whatever the source it observes delivers.",
  });
  const getSpec = defineFunction({
    ...fn(
      "get",
      "one record, with its history and the stages drawn with its place marked."
    ),
    error: CallFailed,
    flow: picture({
      description: options.description,
      id,
      stages,
      start: options.start,
    }),
    readOnly: true,
    input: Schema.Struct({ key: Schema.String }),
    output: Schema.Struct({
      diagram: Schema.String,
      record: Schema.NullOr(Schema.Json),
      waiting: Schema.NullOr(Schema.String),
    }),
  });
  const listSpec = defineFunction({
    ...fn(
      "list",
      "the records moving now, or those that ended, with what each waits for."
    ),
    error: CallFailed,
    readOnly: true,
    input: Schema.Struct({
      ended: Schema.optionalKey(Schema.Boolean),
      stage: Schema.optionalKey(Schema.String),
    }),
    output: Schema.Struct({
      records: Schema.Array(Summary),
      unreadable: Schema.Array(Schema.String),
    }),
  });
  const draw = (at?: string) =>
    diagram({
      at,
      id,
      setLabel: options.set?.label,
      stages,
      start: options.start,
      version,
    });

  interface Handle {
    readonly start: (key: string, data: D) => Effect.Effect<boolean, unknown>;
    readonly startMany: (
      set: string,
      items: readonly { readonly key: string; readonly data: D }[]
    ) => Effect.Effect<number, unknown>;
    readonly moveTo: (
      key: string,
      to: string,
      patch?: Readonly<Record<string, unknown>>
    ) => Effect.Effect<boolean, unknown>;
  }
  const Flow = Context.Service<Handle>(`iii-effect-flow/${id}`);

  const layer = Layer.unwrap(
    Effect.gen(function* buildFlow() {
      // What the flow's background work and the starts a trigger makes run with: the layer's own services.
      const services = yield* Effect.context<R | IIIWorker>();
      const base = `flow.${id}`;
      const journal = yield* makeStateJournal({
        base,
        flush: options.flush ?? true,
        retryFor: options.retryStateFor ?? "1 minute",
        timeout: "10 seconds",
        worker: options.worker,
      });
      const store = makeStore(journal, base);
      const fork = yield* FiberSet.makeRuntime<R | IIIWorker, unknown, never>();
      const timers = new Map<string, number>();
      // The dispatch of each try whose call has not answered yet, by `<key>@<visit>`.
      const dispatched = new Map<string, Dispatch>();
      const semaphores = new Map<string, Semaphore.Semaphore>();
      for (const [name, stage] of Object.entries(stages)) {
        if (isWork(stage)) {
          semaphores.set(name, yield* Semaphore.make(stage.concurrency ?? 10));
        }
      }
      /**
       * Call `<id>::<stage>` for one try, once per record and visit at a time. A dispatch that finds
       * one still under way (its try has just finished, its answer not yet back) leaves a note, and
       * that one dispatches again when it ends: a record reopened meanwhile is not left waiting.
       */
      const dispatchTry = (record: Stored): void => {
        const tag = `${record.key}@${record.visit}`;
        const spec = stageSpecs[record.stage];
        const stage = stages[record.stage];
        const running = dispatched.get(tag);
        if (running !== undefined) {
          running.again = record;
          return;
        }
        if (spec === undefined || !isWork(stage)) {
          return;
        }
        const limit = Duration.sum(
          Duration.fromInputUnsafe(stage.timeout ?? "10 minutes"),
          Duration.seconds(30)
        );
        // Registered before the fork: a call that answers at once must find its own entry to remove.
        const entry: Dispatch = {};
        dispatched.set(tag, entry);
        entry.fiber = fork(
          call(
            spec,
            { key: record.key, visit: record.visit },
            { dispatch: "remote", timeout: limit }
          ).pipe(
            Effect.catchCause((cause) =>
              Effect.logDebug(
                `${id}: try of ${record.key}: ${messageOf(cause)}; the sweep will see it`
              )
            ),
            Effect.ensuring(
              Effect.sync(() => {
                if (dispatched.get(tag) === entry) {
                  dispatched.delete(tag);
                }
                if (entry.again !== undefined) {
                  dispatchTry(entry.again);
                }
              })
            )
          )
        );
      };
      const rt: Runtime<D, R> = {
        answerId: answerSpec.id,
        askWith:
          options.askWith ??
          (() =>
            Effect.die(
              new Error(`${id}: a stage asks, and the flow has no askWith`)
            )),
        arm: (key, at) =>
          Effect.gen(function* armTimer() {
            const armed = timers.get(key);
            if (armed !== undefined && armed <= at) {
              return;
            }
            timers.set(key, at);
            const wait = Math.max(0, at - (yield* Clock.currentTimeMillis));
            fork(
              Effect.sleep(Duration.millis(wait)).pipe(
                Effect.andThen(
                  Effect.sync(
                    () => timers.get(key) === at && timers.delete(key)
                  )
                ),
                Effect.andThen(
                  call(
                    sweepSpec,
                    { key },
                    { dispatch: "remote", timeout: "1 minute" }
                  )
                ),
                Effect.catchCause((cause) =>
                  Effect.logDebug(
                    `${id}: timer for ${key}: ${messageOf(cause)}; the sweep will see it`
                  )
                )
              )
            );
          }),
        attend: (record) => attend(rt, record),
        decode: (json) => Schema.decodeUnknownEffect(codec)(json),
        validate: (value) =>
          Schema.decodeUnknownEffect(Schema.toType(options.data))(value),
        dispatch: (record) =>
          Effect.sync(() => {
            dispatchTry(record);
          }),
        encode: (data) => Schema.encodeEffect(codec)(data),
        places: (stage) => semaphores.get(stage),
        fork: (effect) => {
          fork(effect);
        },
        id,
        leaseMillis: Duration.toMillis(
          Duration.fromInputUnsafe(options.leaseFor ?? "30 seconds")
        ),
        memberEnded: (set, key) => sets.memberEnded(set, key),
        migrate: options.migrate,
        owner: `${options.worker}/${process.pid}/${Date.now()}`,
        running: new Set(),
        stageSpecs,
        stages,
        store,
        version,
      };
      const sets = makeSets(rt, options);
      const start = (key: string, data: D) =>
        Effect.gen(function* startRecord() {
          const now = yield* Clock.currentTimeMillis;
          const record: Stored = {
            attempts: 0,
            data: yield* rt.encode(data),
            enteredAt: now,
            history: [{ at: now, stage: options.start }],
            key,
            stage: options.start,
            v: version,
            visit: 1,
          };
          const made = yield* store.create(record);
          if (made) {
            yield* rt.attend(record);
          }
          return made;
        });
      const sweep = makeSweep(rt, options, sets, start);
      const handlers = [
        ...Object.entries(stageSpecs).map(([name, spec]) =>
          implement(spec, (input) =>
            tryStage(rt, name, input).pipe(
              Effect.map((outcome) => ({ outcome })),
              Effect.mapError(asCallFailed(spec.id))
            )
          )
        ),
        implement(answerSpec, ({ choice, key, text }) =>
          answer(rt, key, { choice, text }).pipe(
            Effect.map((outcome) => ({ outcome })),
            Effect.mapError(asCallFailed(answerSpec.id))
          )
        ),
        implement(sweepSpec, ({ key }) =>
          Effect.gen(function* sweepNow() {
            if (key !== undefined) {
              yield* sweep.one(key);
              return { failed: [], looked: 1, started: 0, unreadable: [] };
            }
            const swept = yield* sweep.all;
            return {
              ...swept,
              failed: [...swept.failed],
              unreadable: [...swept.unreadable],
            };
          }).pipe(Effect.mapError(asCallFailed(sweepSpec.id)))
        ),
        implement(releaseSpec, () =>
          sweep.all.pipe(
            Effect.map(({ looked }) => ({ looked })),
            Effect.mapError(asCallFailed(releaseSpec.id))
          )
        ),
        implement(getSpec, ({ key }) =>
          store.get(key).pipe(
            Effect.map((found) => ({
              diagram: draw(Option.getOrUndefined(found)?.stage),
              record: Option.match(found, {
                onNone: () => null,
                onSome: (record) => record as Schema.Json,
              }),
              waiting: Option.match(found, {
                onNone: () => null,
                onSome: (record) => waitingOf(record, stages[record.stage]),
              }),
            }))
          )
        ),
        implement(listSpec, ({ ended, stage }) =>
          (ended === true ? store.listEnded : store.listMoving).pipe(
            Effect.map((listed) => ({
              records: listed.records
                .filter(
                  (record) => stage === undefined || record.stage === stage
                )
                .map((record) => ({
                  enteredAt: record.enteredAt,
                  key: record.key,
                  stage: record.stage,
                  visit: record.visit,
                  waiting: waitingOf(record, stages[record.stage]),
                })),
              unreadable: [...listed.unreadable],
            }))
          )
        ),
      ];
      const tick = schedule(
        {
          cron: Result.getOrThrow(
            cronForInterval(options.sweep ?? "30 seconds")
          ),
          description: `${options.description}: the net, on a timer.`,
          id: `${id}::tick`,
        },
        () =>
          call(sweepSpec, {}, { dispatch: "remote" }).pipe(
            Effect.asVoid,
            Effect.orDie
          )
      );
      // Recovery does not wait for the first tick: what a stopped process left is looked at now.
      const firstSweep = Layer.effectDiscard(
        Effect.sync(() => {
          fork(
            call(
              sweepSpec,
              {},
              { dispatch: "remote", timeout: "5 minutes" }
            ).pipe(
              // The flow's own functions may not be registered the moment the layer starts.
              Effect.retry({
                schedule: Schedule.min([
                  Schedule.exponential("200 millis", 2),
                  Schedule.spaced("10 seconds"),
                ]),
                times: 10,
              }),
              Effect.catchCause((cause) =>
                Effect.logWarning(`${id}: first sweep: ${messageOf(cause)}`)
              ),
              Effect.asVoid
            )
          );
        })
      );
      // What a timer or a try could not do while the engine was away is looked at as soon as the
      // connection is back, not at the next tick.
      const sweepOnReconnect = Layer.effectDiscard(
        Effect.sync(() => {
          fork(
            Stream.runForEach(reconnects, () =>
              // A call in flight when the connection dropped never answers (the SDK does not fail
              // it): stop waiting for it, so its place in the stage is free again. A handler still
              // running here keeps its lease, and a try dispatched again is turned away.
              Effect.forEach(
                [...dispatched.values()],
                (entry) =>
                  entry.fiber === undefined
                    ? Effect.void
                    : Fiber.interrupt(entry.fiber),
                { discard: true }
              ).pipe(
                Effect.andThen(
                  Effect.sync(() => {
                    dispatched.clear();
                  })
                ),
                Effect.andThen(
                  call(
                    sweepSpec,
                    {},
                    { dispatch: "remote", timeout: "5 minutes" }
                  ).pipe(
                    Effect.retry({
                      schedule: Schedule.spaced("1 second"),
                      times: 10,
                    }),
                    Effect.catchCause((cause) =>
                      Effect.logWarning(
                        `${id}: sweep after reconnecting: ${messageOf(cause)}`
                      )
                    )
                  )
                ),
                Effect.asVoid
              )
            )
          );
        })
      );
      const handle = Layer.succeed(Flow, {
        start: (key, data) => start(key, data).pipe(Effect.provide(services)),
        startMany: (set, items) =>
          options.set === undefined
            ? Effect.die(
                new Error(`${id}: startMany needs the flow to declare a set`)
              )
            : sets.startMany(set, items).pipe(Effect.provide(services)),
        moveTo: (key, to, patch) =>
          Effect.gen(function* moveFromOutside() {
            const found = yield* store.get(key);
            if (Option.isNone(found) || found.value.endedAt !== undefined) {
              return false;
            }
            return yield* move(
              rt,
              found.value,
              patch === undefined ? { to } : { patch, to }
            );
          }).pipe(Effect.provide(services)),
      });
      return Layer.mergeAll(
        firstSweep,
        sweepOnReconnect,
        tick.layer,
        handle
      ).pipe(Layer.provideMerge(serve(...handlers)));
    })
  );

  return {
    /** The stages as text, with `at` marked. */
    diagram: draw,
    /** Serve the flow; provide what its stages need, and provide it to the trigger that starts records. */
    layer,
    /** Look at every record whenever `source` is called: a hold lifted, a setting changed. */
    releaseOn: (source: string) =>
      Layer.effectDiscard(
        observe(source, releaseSpec, { id: `${id}::release@${source}` })
      ),
    /** Start a record; false when one with `key` exists or existed: an event delivered twice starts one. */
    start: (key: string, data: D) => Flow.use((flow) => flow.start(key, data)),
    /** Start a set; members already started are not started again. The flow must declare `set`. */
    startMany: (
      set: string,
      items: readonly { readonly key: string; readonly data: D }[]
    ) => Flow.use((flow) => flow.startMany(set, items)),
    /**
     * Move a record from outside (a cancel, a reschedule), as its stage's `next` allows; false when
     * there is no such record, it ended, or it moved meanwhile. A move `next` does not name fails.
     * A try already running in the stage it leaves is not stopped: its outside call may still happen.
     */
    moveTo: (key: string, to: NoInfer<S>, patch?: Partial<D>) =>
      Flow.use((flow) =>
        flow.moveTo(
          key,
          to,
          patch as Readonly<Record<string, unknown>> | undefined
        )
      ),
    /** The flow's functions: `<id>::<stage>` per work stage, `answer`, `sweep`, `release`, `get`, `list`. */
    functions: {
      answer: answerSpec,
      get: getSpec,
      list: listSpec,
      release: releaseSpec,
      stages: stageSpecs,
      sweep: sweepSpec,
    },
  };
};
