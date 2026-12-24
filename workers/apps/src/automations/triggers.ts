// What starts automations by themselves: one observer per automation that is on, of its event or of
// the cron worker's ticks, kept in step with what is saved. The engine delivers to `onTrigger`,
// which saves a run before it answers: a delivery comes once and is kept nowhere else.
import {
  Clock,
  Context,
  Cron,
  DateTime,
  Deferred,
  Effect,
  Exit,
  FiberMap,
  FiberSet,
  Layer,
  Option,
  Result,
  Schedule,
  Schema,
} from "effect";
import {
  CurrentInvocation,
  EvlogLogger,
  implement,
  observe,
  serve,
} from "iii-effect";
import type { IIIWorker, ObserveSource } from "iii-effect";
import { isFire, Tick, toIIIExpression } from "iii-effect-adapters/schedule";

import { settings } from "../settings.ts";
import type { SCHEDULE_FIELDS } from "./check.ts";
import { onTrigger } from "./contracts.ts";
import type { Automation } from "./contracts.ts";
import type { Trigger } from "./definition.ts";
import { begin, handOver, revive } from "./runs.ts";
import { Store } from "./store.ts";
import type { Run } from "./store.ts";

const HOUR = 60 * 60 * 1000;
const observerId = (automation: Automation) =>
  `${onTrigger.id}@${automation.id}.${automation.revision}`;
const automationOf = (observer: string | undefined) =>
  observer?.startsWith(`${onTrigger.id}@`) === true
    ? observer.slice(onTrigger.id.length + 1).replace(/\.\d+$/u, "")
    : undefined;

/** The times of a schedule, or none when they cannot be read. Seconds are not offered. */
export const cronOf = (trigger: Extract<Trigger, { kind: "schedule" }>) =>
  trigger.at.trim().split(/\s+/u).length === 5
    ? Option.getOrUndefined(
        Result.getSuccess(Cron.parse(trigger.at, trigger.timezone))
      )
    : undefined;

const sourceOf = (trigger: Trigger): ObserveSource | undefined => {
  if (trigger.kind === "event") {
    const where = Object.entries(trigger.where ?? {});
    return {
      capture: ["input"],
      filters: Object.fromEntries(
        where.map(([field, value]) => [`input.${field}`, { $eq: value }])
      ),
      function_id: trigger.event,
    };
  }
  const cron = trigger.kind === "schedule" ? cronOf(trigger) : undefined;
  return cron === undefined
    ? undefined
    : {
        args: { expression: toIIIExpression(cron).expression },
        capture: ["input"],
        function_id: "cron::on-tick",
      };
};

/** A time as the steps of a scheduled run read it: that day and hour where the person lives. */
export const scheduledAt = (at: Date, timezone: string) => {
  const local = DateTime.makeZonedUnsafe(at, { timeZone: timezone });
  const starts = DateTime.startOf(local, "day");
  const written = DateTime.formatIsoOffset(local);
  return {
    clock: written.slice(11, 16),
    date: written.slice(0, 10),
    dayEnds: DateTime.formatIsoOffset(
      DateTime.startOf(DateTime.add(starts, { hours: 30 }), "day")
    ),
    dayStarts: DateTime.formatIsoOffset(starts),
    // The time names the run, so a tick delivered twice starts one.
    event_id: at.toISOString(),
    time: at.toISOString(),
  } satisfies Record<(typeof SCHEDULE_FIELDS)[number], string>;
};

/**
 * What the steps read as the event, or none for a tick that is not one of the schedule's: cron runs
 * in UTC, so a schedule in a zone is asked for more ticks than it has times.
 */
const eventOf = (
  trigger: Trigger,
  input: Schema.Json
): Schema.Json | undefined => {
  if (trigger.kind !== "schedule") {
    return input;
  }
  const cron = cronOf(trigger);
  const tick = Schema.decodeUnknownOption(Tick)(input);
  if (cron === undefined || Option.isNone(tick)) {
    return undefined;
  }
  const at = new Date(tick.value.scheduled_time);
  const superset = Cron.parseUnsafe(toIIIExpression(cron).expression, "UTC");
  return isFire(cron, superset, at)
    ? scheduledAt(at, trigger.timezone)
    : undefined;
};

export class Triggers extends Context.Service<
  Triggers,
  {
    /** Watches for an automation, or stops, by how it stands now. Ends once that is so, or in 5 s. */
    readonly follow: (automation: Automation) => Effect.Effect<void>;
    /** Takes a saved run to the harness, in the background. */
    readonly start: (run: Run) => Effect.Effect<void>;
  }
>()("apps/Triggers") {}

const watch = (automation: Automation, active: Deferred.Deferred<boolean>) => {
  const source = sourceOf(automation.trigger);
  return source === undefined
    ? Effect.void
    : Effect.scoped(
        observe(source, onTrigger, { id: observerId(automation) }).pipe(
          Effect.andThen(Deferred.succeed(active, true)),
          Effect.andThen(Effect.never)
        )
      ).pipe(
        Effect.tapError((failed) =>
          Effect.logWarning(
            `What starts ${automation.id} is not watched yet: ${failed.message}`
          )
        ),
        Effect.retry(Schedule.spaced("30 seconds"))
      );
};

const makeTriggers = Effect.gen(function* makeTriggers() {
  // Both run with the worker's own context: what they say belongs to no call that has ended.
  const watched = yield* FiberMap.make<string>();
  const runWatch = yield* FiberMap.runtime(watched)<IIIWorker>();
  const runInBackground = yield* FiberSet.makeRuntime<IIIWorker | Store>();

  return Triggers.of({
    follow: (automation) =>
      Effect.gen(function* follow() {
        if (
          !automation.on ||
          automation.removed ||
          automation.trigger.kind === "byHand"
        ) {
          yield* FiberMap.remove(watched, automation.id);
          return;
        }
        const active = yield* Deferred.make<boolean>();
        runWatch(automation.id, watch(automation, active));
        // Still waiting after that: the event's worker is away, and it is watched once it is back.
        yield* Deferred.await(active).pipe(Effect.timeoutOption("5 seconds"));
      }),
    start: (run) =>
      Effect.sync(() => {
        runInBackground(handOver(run));
      }),
  });
});

/** Switches off an automation that starts too often; true when it did. */
const brake = (automation: Automation) =>
  Effect.gen(function* brakeOne() {
    const store = yield* Store;
    const { mostRunsPerHour } = yield* settings.get;
    const now = yield* Clock.currentTimeMillis;
    const recent = (yield* store.runs(automation.id)).filter(
      (run) => run.startedAt > now - HOUR
    );
    if (recent.length < mostRunsPerHour) {
      return false;
    }
    const off: Automation = {
      ...automation,
      changedAt: now,
      on: false,
      revision: automation.revision + 1,
      stoppedBecause: `It started ${recent.length} times within an hour. Check whether it sets itself off, then switch it on again.`,
    };
    if (yield* store.replace(automation, off)) {
      yield* (yield* Triggers).follow(off);
    }
    (yield* EvlogLogger).warn(
      "An automation was switched off: it started too often",
      { automation: { id: automation.id } }
    );
    return true;
  });

/** What came of asking for a run: it started, it was there already, or there were too many. */
export type Started =
  | { readonly kind: "started"; readonly run: Run }
  | { readonly kind: "already" }
  | { readonly kind: "tooMany" };

/** The one door to a run, whoever asks, so an automation that starts itself is stopped too. */
export const startRun = (automation: Automation, event: Schema.Json) =>
  Effect.gen(function* startOne() {
    if (yield* brake(automation)) {
      return { kind: "tooMany" } satisfies Started;
    }
    const run = yield* begin(automation, event);
    if (Option.isNone(run)) {
      return { kind: "already" } satisfies Started;
    }
    yield* (yield* Triggers).start(run.value);
    return { kind: "started", run: run.value } satisfies Started;
  });

export const onTriggerLive = implement(onTrigger, ({ input }) =>
  Effect.gen(function* triggered() {
    const log = yield* EvlogLogger;
    // Only the engine names an observer: a call by hand carries none and starts nothing.
    const id = automationOf((yield* CurrentInvocation)?.observer);
    const store = yield* Store;
    const found =
      id === undefined
        ? Option.none<Automation>()
        : yield* store.automation(id);
    if (Option.isNone(found) || !found.value.on || found.value.removed) {
      log.set({ automation: { skipped: "nothing to start" } });
      return { started: false };
    }
    const automation = found.value;
    const event = eventOf(automation.trigger, input ?? null);
    if (event === undefined) {
      return { started: false };
    }
    const { kind } = yield* startRun(automation, event);
    log.set({ automation: { start: kind } });
    return { started: kind === "started" };
  })
);

/** Every hour, runs that ended long ago go. */
const tidy = Effect.gen(function* tidyRuns() {
  const store = yield* Store;
  const { keepDays } = yield* settings.get;
  const before = (yield* Clock.currentTimeMillis) - keepDays * 24 * HOUR;
  for (const automation of yield* store.automations) {
    for (const run of yield* store.runs(automation.id)) {
      if (run.endedAt !== undefined && run.endedAt < before) {
        yield* store.forget(run);
      }
    }
  }
});

/** At start: serve the target first, then watch what is on, and hand over what a stop cut off. */
const resume = Effect.gen(function* resumeAll() {
  const store = yield* Store;
  const triggers = yield* Triggers;
  const all = yield* store.automations;
  yield* Effect.forEach(all, triggers.follow, {
    concurrency: 20,
    discard: true,
  });
  for (const automation of all) {
    for (const run of yield* store.runs(automation.id)) {
      if (run.state === "starting") {
        yield* triggers.start(run);
      } else if (run.state === "running") {
        yield* revive(run);
      }
    }
  }
}).pipe(
  Effect.tapError((failed) =>
    Effect.logWarning(`The automations could not be read (${failed.code})`)
  ),
  Effect.retry(Schedule.spaced("10 seconds"))
);

export const triggersLayer = Layer.effect(Triggers, makeTriggers);

export const triggering = serve(onTriggerLive).pipe(
  Layer.merge(
    Layer.effectDiscard(
      Effect.gen(function* background() {
        yield* Effect.forkScoped(resume);
        yield* tidy.pipe(
          Effect.exit,
          Effect.tap((exit) =>
            Exit.isFailure(exit)
              ? Effect.logWarning("Old runs were not cleared", exit.cause)
              : Effect.void
          ),
          Effect.repeat(Schedule.spaced("1 hour")),
          Effect.forkScoped
        );
      })
    )
  )
);
