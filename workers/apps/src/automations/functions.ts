// The functions a person's page and an agent use: save, list, get, switch, run, and the thinking step.
import { randomUUID } from "node:crypto";

import { Clock, Effect, Layer, Option, Schema } from "effect";
import { LanguageModel } from "effect/ai";
import {
  call,
  CurrentInvocation,
  EvlogLogger,
  implement,
  isObserved,
  raise,
  saidOnce,
  serve,
} from "iii-effect";
import * as IiiLanguageModel from "iii-effect-adapters/language-model";
import { runPreCallChain } from "iii-effect-adapters/tool-gate";
import { defineFunction } from "iii-effect/contract";

import { changed } from "../contracts.ts";
import { namedFunctions, problemsOf } from "./check.ts";
import type { FunctionFacts } from "./check.ts";
import {
  ChangedMeanwhile,
  getAutomation,
  listAutomations,
  NoAnswer,
  NoSuchAutomation,
  NotSaved,
  NotStarted,
  runAutomation,
  saveAutomation,
  switchAutomation,
  think,
} from "./contracts.ts";
import type { Automation } from "./contracts.ts";
import { everyStep } from "./definition.ts";
import type { Definition } from "./definition.ts";
import { diagramOf } from "./diagram.ts";
import { thinkingModel } from "./model.ts";
import { chatOf, rowOf, runOfChat } from "./runs.ts";
import { Store } from "./store.ts";
import { cronOf, startRun, Triggers } from "./triggers.ts";

const Arguments = Schema.Struct({
  additionalProperties: Schema.optionalKey(Schema.Unknown),
  properties: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  required: Schema.optionalKey(Schema.Array(Schema.String)),
});
const readArguments = Schema.decodeUnknownOption(Arguments);

/** The engine takes this many ids in one question. */
const BATCH = 32;
export const functionsInfo = defineFunction({
  description: "Functions' schemas, several at once.",
  id: "engine::functions::info",
  input: Schema.Struct({ function_ids: Schema.Array(Schema.String) }),
  output: Schema.Struct({
    functions: Schema.Array(
      Schema.Struct({
        error: Schema.optionalKey(Schema.NullOr(Schema.String)),
        function_id: Schema.String,
        private: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
        request_schema: Schema.optionalKey(Schema.Json),
        response_schema: Schema.optionalKey(Schema.Json),
      })
    ),
  }),
});

const factsOf = (
  fn: (typeof functionsInfo.output.Type)["functions"][number]
): FunctionFacts => {
  const takesThese = Option.getOrUndefined(readArguments(fn.request_schema));
  const isPrivate = fn.private === true;
  const gives = (isPrivate ? fn.request_schema : fn.response_schema) ?? {};
  const facts = {
    gives,
    needs: takesThese?.required ?? [],
    private: isPrivate,
  };
  const named = takesThese?.properties;
  // Fields a schema does not list are refused only by one that says it lists them all; an event's
  // listed fields are the ones to filter on.
  return named !== undefined &&
    (takesThese?.additionalProperties === false || isPrivate)
    ? { ...facts, takes: Object.keys(named) }
    : facts;
};

const readFacts = (ids: readonly string[]) =>
  Effect.gen(function* readAll() {
    const facts = new Map<string, FunctionFacts>();
    for (let at = 0; at < ids.length; at += BATCH) {
      const { functions } = yield* call(functionsInfo, {
        function_ids: ids.slice(at, at + BATCH),
      });
      for (const fn of functions) {
        if ((fn.error ?? undefined) === undefined) {
          facts.set(fn.function_id, factsOf(fn));
        }
      }
    }
    return facts;
  });

/** What the engine's rules for agents say of each function a run would call. */
const askGate = (definition: Definition) =>
  Effect.gen(function* askEach() {
    const asks = new Set<string>();
    const refused: string[] = [];
    for (const step of everyStep(definition.steps)) {
      if (step.kind === "call") {
        const verdict = yield* runPreCallChain(
          { sessionId: "automation-check" },
          {
            arguments: step.with ?? {},
            functionId: step.function,
            id: step.id,
          }
        );
        if (verdict.decision === "hold") {
          asks.add(step.function);
        } else if (verdict.decision === "deny") {
          refused.push(
            `Step ${step.id}: agents and automations may not call ${step.function} here (${verdict.reason}).`
          );
        }
      }
    }
    return { asks: [...asks], refused };
  });

const slug = (name: string): string => {
  const words = name
    .normalize("NFKD")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 30);
  return `${words === "" ? "automation" : words}-${randomUUID().slice(0, 6)}`;
};

const existing = (id: string) =>
  Effect.gen(function* findOne() {
    const found = yield* (yield* Store).automation(id);
    return Option.isSome(found)
      ? found.value
      : yield* new NoSuchAutomation({ id });
  });

/** The page reads the apps again. It is only its news: a save stands whether or not this got out. */
const announce = Effect.gen(function* announceChange() {
  if (yield* isObserved(changed)) {
    const all = yield* (yield* Store).automations;
    yield* raise(changed, { apps: all.length });
  }
}).pipe(saidOnce("telling the page that an automation changed"));

const change = (was: Automation, now: Automation) =>
  Effect.gen(function* changeOne() {
    if (!(yield* (yield* Store).replace(was, now))) {
      return yield* new ChangedMeanwhile({ id: was.id });
    }
    yield* (yield* Triggers).follow(now);
    yield* announce;
    return now;
  });

const saveLive = implement(saveAutomation, ({ id, on = true, ...definition }) =>
  Effect.gen(function* save() {
    const log = yield* EvlogLogger;
    const was = id === undefined ? undefined : yield* existing(id);
    const facts = yield* readFacts(namedFunctions(definition));
    const gate = yield* askGate(definition);
    const thinks = everyStep(definition.steps).some((s) => s.kind === "think");
    const model = thinks ? yield* thinkingModel : undefined;
    const { trigger } = definition;
    const problems = [
      ...problemsOf(definition, facts),
      ...gate.refused,
      ...(trigger.kind === "schedule" && cronOf(trigger) === undefined
        ? [
            `The times ${trigger.at} in ${trigger.timezone} cannot be read: five cron fields and an IANA time zone.`,
          ]
        : []),
      ...(thinks && model === undefined
        ? [
            "It has a think step, and no model is set up on this engine: the person adds a model account first.",
          ]
        : []),
    ];
    if (problems.length > 0) {
      log.set({ automation: { problems: problems.length } });
      return yield* new NotSaved({ problems });
    }
    const now = yield* Clock.currentTimeMillis;
    const next: Automation = {
      ...definition,
      changedAt: now,
      createdAt: was?.createdAt ?? now,
      id: was?.id ?? slug(definition.name),
      on,
      removed: false,
      revision: (was?.revision ?? 0) + 1,
    };
    log.set({ automation: { id: next.id, revision: next.revision } });
    if (was === undefined) {
      if (!(yield* (yield* Store).create(next))) {
        return yield* new ChangedMeanwhile({ id: next.id });
      }
      yield* (yield* Triggers).follow(next);
      yield* announce;
    } else {
      yield* change(was, next);
    }
    return { asksFirst: gate.asks, id: next.id, on };
  })
);

const startedBy = ({ trigger }: Definition): string => {
  if (trigger.kind === "event") {
    return trigger.event;
  }
  return trigger.kind === "schedule"
    ? `${trigger.at} (${trigger.timezone})`
    : "by hand";
};

const listLive = implement(listAutomations, ({ removed = false }) =>
  Effect.gen(function* list() {
    const all = yield* (yield* Store).automations;
    const automations = all
      .filter((automation) => automation.removed === removed)
      .toSorted((a, b) => a.name.localeCompare(b.name))
      .map((automation) => {
        const row = {
          description: automation.description,
          id: automation.id,
          name: automation.name,
          on: automation.on,
          removed: automation.removed,
          startedBy: startedBy(automation),
        };
        const { stoppedBecause } = automation;
        return stoppedBecause === undefined ? row : { ...row, stoppedBecause };
      });
    return { automations };
  })
);

/** The runs `get` shows. */
const SHOWN = 20;

const getLive = implement(getAutomation, ({ id }) =>
  Effect.gen(function* get() {
    const automation = yield* existing(id);
    const runs = (yield* (yield* Store).runs(id)).slice(0, SHOWN);
    return {
      automation,
      diagram: diagramOf(automation),
      runs: yield* Effect.forEach(runs, rowOf, { concurrency: 10 }),
    };
  })
);

const switchLive = implement(switchAutomation, ({ id, to }) =>
  Effect.gen(function* switchOne() {
    (yield* EvlogLogger).set({ automation: { id, to } });
    const was = yield* existing(id);
    // Whoever switches it has seen why it was stopped.
    const { stoppedBecause: _seen, ...kept } = was;
    const now = yield* change(was, {
      ...kept,
      changedAt: yield* Clock.currentTimeMillis,
      on: to === "on",
      removed: to === "remove",
      revision: was.revision + 1,
    });
    return { on: now.on, removed: now.removed };
  })
);

const runLive = implement(runAutomation, ({ event = null, id }) =>
  Effect.gen(function* runNow() {
    const started = yield* startRun(yield* existing(id), event);
    return started.kind === "started"
      ? { chat: chatOf(started.run), run: started.run.id }
      : yield* new NotStarted({ id, reason: started.kind });
  })
);

const Stamp = Schema.Struct({ __harness_session: Schema.String });
const readStamp = Schema.decodeUnknownOption(Stamp);

const thinkLive = implement(think, ({ answer, prompt }) =>
  Effect.gen(function* thinkOnce() {
    const invocation = yield* CurrentInvocation;
    const stamp = readStamp(invocation?.metadata);
    if (
      invocation?.caller?.worker !== "harness" ||
      Option.isNone(stamp) ||
      runOfChat(stamp.value.__harness_session) === undefined
    ) {
      return yield* new NoAnswer({
        reason: "Only a step of a running automation can ask this.",
      });
    }
    const choice = yield* thinkingModel.pipe(
      Effect.mapError(
        (failed) =>
          new NoAnswer({ reason: `No model could be found (${failed.code}).` })
      )
    );
    if (choice === undefined) {
      return yield* new NoAnswer({
        reason: "No model is set up on this engine.",
      });
    }
    const fields = Object.entries(answer).map(
      ([name, what]) =>
        [name, Schema.String.annotate({ description: what })] as const
    );
    const response = yield* LanguageModel.generateObject({
      objectName: "answer",
      prompt,
      schema: Schema.Struct(Object.fromEntries(fields)),
    }).pipe(
      Effect.provide(
        IiiLanguageModel.layer({
          ...choice,
          sessionId: stamp.value.__harness_session,
        })
      ),
      Effect.mapError(
        (failed) =>
          new NoAnswer({
            reason: `The model did not answer: ${failed.reason._tag}`,
          })
      )
    );
    return response.value;
  })
);

export const automationFunctions = Layer.mergeAll(
  serve(saveLive, listLive, getLive),
  serve(switchLive, runLive, thinkLive)
);
