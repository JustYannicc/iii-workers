// Saving an automation: everything that keeps it from working is said at once, before it is stored.
import { randomUUID } from "node:crypto";

import { Clock, Cron, Effect, Equal, Option, Result, Schema } from "effect";
import { call, CurrentInvocation, EvlogLogger, implement } from "iii-effect";
import { runPreCallChain } from "iii-effect-adapters/tool-gate";
import { defineFunction } from "iii-effect/contract";
import { implementDescription } from "person-approval";

import { settings } from "../settings.ts";
import { change, existing, follow } from "./changing.ts";
import { mayBeOlder, namedFunctions, problemsOf } from "./check.ts";
import type { FunctionFacts } from "./check.ts";
import {
  ChangedMeanwhile,
  describeSave,
  NotSaved,
  saveAutomation,
} from "./contracts.ts";
import type { Automation } from "./contracts.ts";
import { cronOf } from "./cron.ts";
import { everyStep } from "./definition.ts";
import type { Definition } from "./definition.ts";
import { describeSaving } from "./describe-save.ts";
import { thinkingModel } from "./model.ts";
import { sessionOf } from "./session.ts";
import { Store } from "./store.ts";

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
        args_format: Schema.optionalKey(Schema.Json),
        error: Schema.optionalKey(Schema.NullOr(Schema.String)),
        function_id: Schema.String,
        metadata: Schema.optionalKey(
          Schema.NullOr(Schema.Record(Schema.String, Schema.Json))
        ),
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
    staysWithPerson: fn.metadata?.on_behalf === "nobody_else",
    watchedWith:
      Option.getOrUndefined(readArguments(fn.args_format))?.required ?? [],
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

/** A schedule that comes more often than it may start would pause itself within the hour. */
const tooOften = (definition: Definition, most: number) =>
  Effect.gen(function* countTimes() {
    const { trigger } = definition;
    const cron = trigger.kind === "schedule" ? cronOf(trigger) : undefined;
    if (cron === undefined) {
      return [];
    }
    const from = Cron.next(
      cron,
      new Date(yield* Clock.currentTimeMillis)
    ).getTime();
    let at = from;
    let times = 0;
    while (times <= most && at < from + HOUR) {
      times += 1;
      at = Cron.next(cron, new Date(at)).getTime();
    }
    return times > most
      ? [
          `It runs more than ${most} times an hour and would be paused for that. Take a slower schedule, or set mostRunsPerHour if the person wants it that often.`,
        ]
      : [];
  });

const HOUR = 60 * 60 * 1000;

const NOT_ITS_OWN = new Set([
  "_caller_worker_id",
  "changedAt",
  "createdAt",
  "removed",
  "savedIn",
  "since",
  "stoppedAt",
  "stoppedBecause",
  "watchedAs",
]);

/**
 * Fields the definition does not have. The contract would drop them, and an automation with a
 * misspelled condition would do something else than it says.
 */
const misspelled = Effect.gen(function* findMisspelled() {
  const sent = Schema.decodeUnknownOption(
    Schema.Record(Schema.String, Schema.Json)
  )((yield* CurrentInvocation)?.payload);
  if (Option.isNone(sent)) {
    return [];
  }
  // The engine's own stamp aside, and what `get` shows beside the definition it is asked for.
  const input = Object.fromEntries(
    Object.entries(sent.value).filter(([name]) => !NOT_ITS_OWN.has(name))
  );
  const read = Schema.decodeUnknownResult(
    Schema.toCodecJson(saveAutomation.input),
    { errors: "all", onExcessProperty: "error" }
  )(input);
  return Result.isSuccess(read)
    ? []
    : [`It has fields there are none of: ${String(read.failure)}`];
});

/** What only the engine can say of a definition: its functions, its rules, its models. */
const inspect = (definition: Definition) =>
  Effect.gen(function* inspectOne() {
    const facts = yield* readFacts(namedFunctions(definition));
    const gate = yield* askGate(definition);
    const { trigger } = definition;
    const problems = [
      ...(yield* misspelled),
      ...problemsOf(definition, facts),
      ...gate.refused,
      ...(yield* tooOften(
        definition,
        definition.mostRunsPerHour ?? (yield* settings.get).mostRunsPerHour
      )),
    ];
    if (trigger.kind === "schedule" && cronOf(trigger) === undefined) {
      problems.push(
        `The times ${trigger.at} in ${trigger.timezone} cannot be read or never come: five cron fields and an IANA time zone.`
      );
    }
    const thinks = everyStep(definition.steps).some((s) => s.kind === "think");
    if (thinks && (yield* thinkingModel) === undefined) {
      problems.push(
        "It has a think step, and no model is set up on this engine: the person adds a model account first."
      );
    }
    return { asks: gate.asks, older: mayBeOlder(definition, facts), problems };
  });

/** Another trigger, or on again, watches from now; any other change goes on from where it was. */
const keptWatch = (was: Automation, now: Definition, on: boolean) => {
  const goesOn = was.on === on && Equal.equals(was.trigger, now.trigger);
  if (!goesOn) {
    return {};
  }
  const watchedAs = was.watchedAs ?? was.revision;
  return was.since === undefined
    ? { watchedAs }
    : { since: was.since, watchedAs };
};

const firstOf = (
  definition: Definition,
  on: boolean,
  now: number
): Automation => ({
  ...definition,
  changedAt: now,
  createdAt: now,
  id: slug(definition.name),
  on,
  removed: false,
  revision: 1,
  since: now,
  watchedAs: 1,
});

const changedOf = (
  was: Automation,
  definition: Definition,
  wanted: boolean | undefined,
  now: number
): Automation => {
  const on = wanted ?? was.on;
  const revision = was.revision + 1;
  const next: Automation = {
    ...definition,
    changedAt: now,
    createdAt: was.createdAt,
    id: was.id,
    on,
    // A correction brings back nothing: only switching it on does.
    removed: was.removed && !on,
    revision,
    since: now,
    watchedAs: revision,
    ...keptWatch(was, definition, on),
  };
  // Corrected but still off: why it was stopped stays until somebody switches it on.
  const noted =
    was.stoppedBecause === undefined || on
      ? next
      : { ...next, stoppedBecause: was.stoppedBecause };
  // Asked for by name, off ends its runs too where it was paused before.
  const stoppedAt = wanted === false ? now : was.stoppedAt;
  return stoppedAt === undefined ? noted : { ...noted, stoppedAt };
};

export const saveLive = implement(
  saveAutomation,
  ({ id, on: wanted, revision, ...definition }) =>
    Effect.gen(function* save() {
      const log = yield* EvlogLogger;
      const was = id === undefined ? undefined : yield* existing(id);
      if (was !== undefined && (revision ?? was.revision) !== was.revision) {
        return yield* new ChangedMeanwhile({ id: was.id });
      }
      const { asks, older, problems } = yield* inspect(definition);
      if (problems.length > 0) {
        log.set({ automation: { problems: problems.length } });
        return yield* new NotSaved({ problems });
      }
      const now = yield* Clock.currentTimeMillis;
      const on = wanted ?? was?.on ?? true;
      const next =
        was === undefined
          ? firstOf(definition, on, now)
          : changedOf(was, definition, wanted, now);
      log.set({ automation: { id: next.id, revision: next.revision } });
      const chat = sessionOf(yield* CurrentInvocation);
      const kept = chat === undefined ? next : { ...next, savedIn: chat };
      if (was === undefined && !(yield* (yield* Store).create(kept))) {
        return yield* new ChangedMeanwhile({ id: next.id });
      }
      if (on && was?.on === false) {
        // It gets a whole hour's starts again: the ones before are what stopped it.
        yield* (yield* Store).forgetStarts(kept.id);
      }
      const watching =
        was === undefined ? yield* follow(kept) : yield* change(was, kept);
      return {
        asksFirst: asks,
        id: next.id,
        mayStartForOlder: older,
        on,
        watching,
      };
    })
);

export const describeSaveLive = implementDescription(
  describeSave,
  describeSaving
);
