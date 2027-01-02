// Saving an automation: everything that keeps it from working is said at once, before it is stored.
import { randomUUID } from "node:crypto";

import { Clock, Cron, Effect, Equal, Option, Result, Schema } from "effect";
import {
  CurrentInvocation,
  EvlogLogger,
  implement,
  saidOnce,
} from "iii-effect";
import { runPreCallChain } from "iii-effect-adapters/tool-gate";

import { settings } from "../settings.ts";
import { change, existing, follow } from "./changing.ts";
import { chatAgent } from "./chat-agent.ts";
import {
  lengthProblems,
  mayBeOlder,
  namedFunctions,
  problemsOf,
} from "./check.ts";
import { sumOf } from "./confirmed.ts";
import {
  ChangedMeanwhile,
  describeRun,
  describeSave,
  describeSwitch,
  NotSaved,
  saveAutomation,
} from "./contracts.ts";
import type { Automation } from "./contracts.ts";
import { cronOf } from "./cron.ts";
import { everyStep, startsChats } from "./definition.ts";
import type { Definition } from "./definition.ts";
import {
  hasRoomForReads,
  describeRunning,
  describeSaving,
  describeSwitching,
} from "./describe-save.ts";
import { differences } from "./differences.ts";
import { readFacts } from "./facts.ts";
import { thinkingModel } from "./model.ts";
import { accountProblems } from "./named-account.ts";
import { calledBy, madeAs } from "./next.ts";
import { notAllowed } from "./only-reads.ts";
import { findAccounts } from "./private-accounts.ts";
import { privateProblems } from "./private-reads.ts";
import { savedByCaller } from "./session.ts";
import { Store } from "./store.ts";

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
            functionId: madeAs(step.function),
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
  "accounts",
  "changedAt",
  "confirmed",
  "createdAt",
  "removed",
  "savedIn",
  "savedInMade",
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
    const tooLong = lengthProblems(definition);
    if (tooLong.length > 0) {
      return { accounts: {}, asks: [], older: false, problems: tooLong };
    }
    const facts = yield* readFacts(namedFunctions(definition));
    const gate = yield* askGate(definition);
    const { trigger } = definition;
    const problems = [
      ...(yield* misspelled),
      ...problemsOf(definition, facts),
      ...gate.refused,
      ...(yield* notAllowed(definition.steps, facts)),
      ...privateProblems(definition),
      ...accountProblems(definition.steps, facts),
      ...(hasRoomForReads(definition)
        ? []
        : [
            "What it reads does not fit on the card the person confirms: give it a shorter name, or make two automations with fewer accounts or calendars each.",
          ]),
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
    if (startsChats(definition.steps)) {
      const { problem } = yield* chatAgent();
      problems.push(...(problem === undefined ? [] : [problem]));
      if (!thinks && (yield* thinkingModel) === undefined) {
        problems.push(
          "It has a chat step, and no model is set up on this engine: the person adds a model account first."
        );
      }
    }
    const accounts = yield* findAccounts(definition);
    problems.push(...accounts.problems);
    return {
      accounts: accounts.ids,
      asks: gate.asks,
      older: mayBeOlder(definition, facts),
      problems,
    };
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

/** A definition with what its checksum is made over beside it. */
type Confirmed = Definition & Pick<Automation, "accounts">;

const firstOf = (
  definition: Confirmed,
  on: boolean,
  now: number
): Automation => ({
  ...definition,
  changedAt: now,
  confirmed: sumOf(definition),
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
  definition: Confirmed,
  wanted: boolean | undefined,
  now: number
): Automation => {
  const on = wanted ?? was.on;
  const revision = was.revision + 1;
  const next: Automation = {
    ...definition,
    changedAt: now,
    confirmed: sumOf(definition),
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

const READ_FIRST =
  "A change replaces the whole automation, and what is left out is gone. Read it with apps::automations::get, change that, and send all of it back with its revision.";

export const saveLive = implement(
  saveAutomation,
  ({ id, on: wanted, revision, ...definition }) =>
    Effect.gen(function* save() {
      const log = yield* EvlogLogger;
      const was = id === undefined ? undefined : yield* existing(id);
      if (
        was !== undefined &&
        revision !== undefined &&
        revision !== was.revision
      ) {
        return yield* new ChangedMeanwhile({ id: was.id });
      }
      if (was !== undefined && revision === undefined) {
        return yield* new NotSaved({ problems: [READ_FIRST] });
      }
      const { accounts, asks, older, problems } = yield* inspect(definition);
      if (problems.length > 0) {
        log.set({ automation: { problems: problems.length } });
        return yield* new NotSaved({ problems });
      }
      const now = yield* Clock.currentTimeMillis;
      const on = wanted ?? was?.on ?? true;
      const confirmed =
        Object.keys(accounts).length === 0
          ? definition
          : { ...definition, accounts };
      const next =
        was === undefined
          ? firstOf(confirmed, on, now)
          : changedOf(was, confirmed, wanted, now);
      log.set({ automation: { id: next.id, revision: next.revision } });
      const kept: Automation = { ...next, ...(yield* savedByCaller) };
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

/** The gate waits half a second for the line, for what it asks before it too. */
const LOOK = "150 millis";

/** The automation a question is about, when it can be read in time; what kept it from that is said. */
const lookedUp = (id: string, why: string) =>
  existing(id).pipe(
    Effect.timeout(LOOK),
    saidOnce(why),
    Effect.map(Option.getOrUndefined)
  );

export const describeSwitchLive = implement(
  describeSwitch,
  ({ arguments: { id, to } }) =>
    lookedUp(id, "reading what is switched").pipe(
      Effect.map((was) => ({ summary: describeSwitching(id, to, was) }))
    )
);

export const describeRunLive = implement(
  describeRun,
  ({ arguments: { event, id } }) =>
    lookedUp(id, "reading what is started").pipe(
      Effect.map((was) => ({ summary: describeRunning(id, event, was) }))
    )
);

/** What the person is asked: for a change, also what it makes different of the one that is there. */
export const describeSaveLive = implement(
  describeSave,
  ({ arguments: input }) =>
    Effect.gen(function* describeOne() {
      const { id, revision } = input;
      if (id === undefined || lengthProblems(input).length > 0) {
        return { summary: describeSaving(input) };
      }
      const was = yield* lookedUp(id, "reading what a change is made to");
      // Compared with another one than it was made from, the line would not be about this change.
      const changes =
        was === undefined || was.revision !== revision
          ? "unread"
          : differences(was, input);
      const calledBefore = new Set(
        was === undefined ? [] : calledBy(was.steps)
      );
      // On as it was, it is not switched. Off again still ends a run that somebody started by hand.
      const { on, ...unswitched } = input;
      return {
        summary: describeSaving(
          on === true && was?.on === true ? unswitched : input,
          changes,
          calledBefore
        ),
      };
    })
);
