// The automations and their runs, in the state worker: every write a compare-and-set that is on disk
// before it counts. Runs are kept per automation, so one that runs often slows no other down.
import { Context, Effect, Layer, Option, Schema } from "effect";
import type { IIIWorker } from "iii-effect";
import { makeStateJournal } from "iii-effect-workflow/journal";
import type { Table } from "iii-effect-workflow/journal";
import type { CallFailed } from "iii-effect/contract";

import { StoredAutomation } from "./contracts.ts";
import type { Automation } from "./contracts.ts";
import { DefinitionSchema } from "./definition.ts";

const WORKER = "apps";
const AUTOMATIONS = "apps.automations";
const runsOf = (automation: string) => `apps.runs.${automation}`;
const runSlot = (run: {
  readonly automation: string;
  readonly id: string;
}) => ({ key: run.id, scope: runsOf(run.automation) });

export const StoredRun = Schema.Struct({
  automation: Schema.String,
  endedAt: Schema.optionalKey(Schema.Finite),
  event: Schema.Json,
  id: Schema.String,
  name: Schema.String,
  startedAt: Schema.Finite,
  /** `starting` until the harness has it. */
  state: Schema.Literals(["starting", "running", "done", "failed"]),
  /** The steps as they were when it started: a change reaches the next run, not this one. */
  steps: DefinitionSchema.fields.steps,
  why: Schema.optionalKey(Schema.String),
});
export type Run = typeof StoredRun.Type;

const automations: Table<Automation> = {
  codec: Schema.toCodecJson(StoredAutomation),
};
const runs: Table<Run> = { codec: Schema.toCodecJson(StoredRun) };
const TOKEN = { key: "token", scope: "apps.router" };
const tokens: Table<string> = { codec: Schema.toCodecJson(Schema.String) };

type Kept<A> = Effect.Effect<A, CallFailed>;

export class Store extends Context.Service<
  Store,
  {
    readonly automation: (id: string) => Kept<Option.Option<Automation>>;
    readonly automations: Kept<readonly Automation[]>;
    /** False when one with that id is there already. */
    readonly create: (automation: Automation) => Kept<boolean>;
    /** False when it is no longer `was`. */
    readonly replace: (was: Automation, now: Automation) => Kept<boolean>;
    readonly run: (automation: string, id: string) => Kept<Option.Option<Run>>;
    /** The latest first. */
    readonly runs: (automation: string) => Kept<readonly Run[]>;
    /** False when this run was there already: the same event, delivered twice. */
    readonly begin: (run: Run) => Kept<boolean>;
    readonly move: (was: Run, now: Run) => Kept<boolean>;
    readonly forget: (run: Run) => Kept<void>;
    /** What llm-router knows this worker's provider by; it refuses to be told again without it. */
    readonly token: Kept<Option.Option<string>>;
    readonly keepToken: (token: string) => Kept<void>;
  }
>()("apps/Store") {}

export const storeLayer: Layer.Layer<Store, never, IIIWorker> = Layer.effect(
  Store,
  Effect.gen(function* openStore() {
    const journal = yield* makeStateJournal({
      base: AUTOMATIONS,
      flush: true,
      retryFor: "20 seconds",
      timeout: "5 seconds",
      worker: WORKER,
    });
    const slot = (key: string) => ({ key, scope: AUTOMATIONS });
    return Store.of({
      automation: (id) => journal.get(automations, slot(id)),
      automations: journal.list(automations, AUTOMATIONS),
      begin: (run) =>
        journal.create(runs, runSlot(run), run).pipe(Effect.map(Option.isNone)),
      create: (automation) =>
        journal
          .create(automations, slot(automation.id), automation)
          .pipe(Effect.map(Option.isNone)),
      forget: (run) => journal.remove(runSlot(run)),
      keepToken: (token) =>
        Effect.gen(function* keepToken() {
          const was = yield* journal.create(tokens, TOKEN, token);
          if (Option.isSome(was)) {
            yield* journal.swap(tokens, TOKEN, was.value, token);
          }
        }),
      move: (was, now) => journal.swap(runs, runSlot(was), was, now),
      replace: (was, now) => journal.swap(automations, slot(was.id), was, now),
      run: (automation, id) => journal.get(runs, runSlot({ automation, id })),
      runs: (automation) =>
        journal
          .list(runs, runsOf(automation))
          .pipe(
            Effect.map((found) =>
              found.toSorted((a, b) => b.startedAt - a.startedAt)
            )
          ),
      token: journal.get(tokens, TOKEN),
    });
  })
);
