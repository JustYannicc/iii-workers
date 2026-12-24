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
  FiberMap,
  FiberSet,
  Layer,
  Option,
  Predicate,
  Result,
  Schedule,
  Schema,
  Semaphore,
} from "effect";
import {
  call,
  CurrentInvocation,
  EvlogLogger,
  implement,
  observe,
  saidOnce,
  serve,
} from "iii-effect";
import type { IIIWorker, ObserveSource } from "iii-effect";
import { isFire, Tick, toIIIExpression } from "iii-effect-adapters/schedule";
import { notify } from "notify/contracts";

import { settings } from "../settings.ts";
import { isClosed } from "./check.ts";
import type { SCHEDULE_FIELDS } from "./check.ts";
import { onTrigger } from "./contracts.ts";
import type { Automation } from "./contracts.ts";
import type { Trigger } from "./definition.ts";
import {
  chatOf,
  finish,
  handOver,
  isToStop,
  lookAfter,
  newRun,
  stop,
  SWITCHED_OFF,
} from "./runs.ts";
import type { By } from "./runs.ts";
import { Store } from "./store.ts";
import type { Run } from "./store.ts";

const DAY = 24 * 60 * 60 * 1000;
const observerId = (automation: Automation) =>
  `${onTrigger.id}@${automation.id}.${automation.watchedAs ?? automation.revision}`;
/** Which automation, and which revision of its trigger, an observer of ours is for. */
const watcherOf = (observer: string | undefined) => {
  const found = /@(?<id>[^@]+)\.(?<revision>\d+)$/u.exec(
    observer ?? ""
  )?.groups;
  return found?.id !== undefined &&
    observer === `${onTrigger.id}@${found.id}.${found.revision}`
    ? { id: found.id, revision: Number(found.revision) }
    : undefined;
};

/** The times of a schedule, or none when they cannot be read or never come. */
export const cronOf = (trigger: Extract<Trigger, { kind: "schedule" }>) => {
  // Seconds are not offered.
  const cron =
    trigger.at.trim().split(/\s+/u).length === 5
      ? Option.getOrUndefined(
          Result.getSuccess(Cron.parse(trigger.at, trigger.timezone))
        )
      : undefined;
  const comes =
    cron !== undefined &&
    Result.isSuccess(Result.try(() => Cron.next(cron, new Date())));
  return comes ? cron : undefined;
};

const sourceOf = (trigger: Trigger): ObserveSource | undefined => {
  if (trigger.kind === "event") {
    if (isClosed(trigger.event)) {
      return undefined;
    }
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
    /**
     * Watches for an automation, or stops, by how it stands now. True once that is so; false when
     * what it watches did not take the observer within 5 s: its worker is away, and it is watched
     * when that is back, or it refuses.
     */
    readonly follow: (automation: Automation) => Effect.Effect<boolean>;
    /** Sends word to the person in the background, so no start waits for it. */
    readonly tell: (
      word: Effect.Effect<unknown, never, IIIWorker>
    ) => Effect.Effect<void>;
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
  const handing = yield* FiberMap.make<string>();
  const runHandOver = yield* FiberMap.runtime(handing)<IIIWorker | Store>();
  const store = yield* Store;
  /** One change of what is watched at a time, per automation. */
  const turns = new Map<string, Semaphore.Semaphore>();
  const turnOf = (id: string) => {
    const turn = turns.get(id) ?? Semaphore.makeUnsafe(1);
    turns.set(id, turn);
    return turn;
  };
  const runInBackground = yield* FiberSet.makeRuntime<IIIWorker | Store>();
  /** What each is watched as, and whether that took. */
  const watching = new Map<
    string,
    { readonly active: Deferred.Deferred<boolean>; readonly as: string }
  >();

  return Triggers.of({
    follow: ({ id, ...given }) =>
      Effect.gen(function* follow() {
        const active = yield* Effect.gen(function* watchAsKept() {
          // As it is kept now: whoever asks may hold an older copy than the last one that asked.
          const automation = yield* store.automation(id).pipe(
            Effect.map(Option.getOrElse(() => ({ ...given, id, on: false }))),
            Effect.catchTag("CallFailed", (failed) =>
              Effect.logWarning(
                `${id} could not be read again (${failed.code})`
              ).pipe(Effect.as({ ...given, id }))
            )
          );
          if (
            !automation.on ||
            automation.removed ||
            automation.trigger.kind === "byHand"
          ) {
            watching.delete(id);
            yield* FiberMap.remove(watched, id);
            return;
          }
          const as = observerId(automation);
          const under = watching.get(id);
          if (under?.as === as && (yield* FiberMap.has(watched, id))) {
            // The trigger is the same: observing again would miss what happens in between.
            return under.active;
          }
          const fresh = yield* Deferred.make<boolean>();
          watching.set(id, { active: fresh, as });
          runWatch(id, watch(automation, fresh));
          return fresh;
        }).pipe((change) => turnOf(id).withPermit(change));
        return (
          active === undefined ||
          Option.isSome(
            yield* Deferred.await(active).pipe(
              Effect.timeoutOption("5 seconds")
            )
          )
        );
      }),
    start: (run) =>
      Effect.sync(() => {
        // One that is still being handed over goes on trying by itself.
        runHandOver(chatOf(run), handOver(run), { onlyIfMissing: true });
      }),
    tell: (word) =>
      Effect.sync(() => {
        runInBackground(word);
      }),
  });
});

/** An event's time is its service's clock, which may be this much behind ours. */
const CLOCKS_DIFFER = 2 * 60_000;
/** What waited comes when it is watched. Later on an old time is only what a service makes of it. */
const CATCHING_UP = 60 * 60_000;

/**
 * Whether an event is from before the automation watched. A worker keeps what nobody took: the first
 * to watch a mailbox again would otherwise be handed every mail since the last one stopped. An event
 * that does not say when it happened counts as new.
 */
const isOld = (
  automation: Automation,
  event: Schema.Json,
  now: number
): boolean => {
  const said =
    Predicate.hasProperty(event, "at") && Predicate.isString(event.at)
      ? event.at
      : "";
  // A day alone lasts until it is over everywhere.
  const at = /^\d{4}-\d{2}-\d{2}$/u.test(said)
    ? Date.parse(said) + 36 * 60 * 60_000
    : Date.parse(said);
  const since = automation.since ?? automation.createdAt;
  return now < since + CATCHING_UP && at < since - CLOCKS_DIFFER;
};

/** A word to the person, in their own chat. The page says it too, so one that fails loses nothing. */
const tellPaused = (automation: Automation, why: string) =>
  call(
    notify,
    {
      body: `${why} What happens until then is left out.`,
      title: `Paused: ${automation.name}`,
    },
    { timeout: "20 seconds" }
  ).pipe(saidOnce("telling the person that an automation was paused"));

/** Pauses an automation that starts too often. */
const brake = (automation: Automation, times: number) =>
  Effect.gen(function* brakeOne() {
    if (!automation.on) {
      // Off already, and started by hand or by another one: whoever asked hears that it was too often.
      return;
    }
    const store = yield* Store;
    const off = {
      ...automation,
      changedAt: yield* Clock.currentTimeMillis,
      on: false,
      revision: automation.revision + 1,
      stoppedBecause: `It started ${times} times within an hour, so it was paused. Either a lot happened at once, or it sets itself off. Look at its runs, then switch it on again.`,
    };
    // Of many starts at the same moment one gets to pause it, and tells the person once.
    if (yield* store.replace(automation, off)) {
      yield* (yield* Triggers).follow(off);
      yield* (yield* Triggers).tell(tellPaused(automation, off.stoppedBecause));
    }
    (yield* EvlogLogger).warn(
      "An automation was switched off: it started too often",
      { automation: { id: automation.id } }
    );
  });

/** What came of asking for a run: it started, it was there already, or there were too many. */
export type Started =
  | { readonly kind: "started"; readonly run: Run }
  | { readonly kind: "already" }
  | { readonly kind: "tooMany" };

/** The one door to a run, whoever asks, so an automation that starts itself is stopped too. */
export const startRun = (automation: Automation, event: Schema.Json, by: By) =>
  Effect.gen(function* startOne() {
    const store = yield* Store;
    const run = yield* newRun(automation, event, by);
    if (yield* store.has(run)) {
      return { kind: "already" } satisfies Started;
    }
    const most =
      automation.mostRunsPerHour ?? (yield* settings.get).mostRunsPerHour;
    const times = yield* store.countStart(automation.id, run.startedAt, most);
    if (Option.isSome(times)) {
      yield* brake(automation, times.value);
      return { kind: "tooMany" } satisfies Started;
    }
    if (!(yield* store.begin(run))) {
      return { kind: "already" } satisfies Started;
    }
    if (by === "event") {
      // Switched off while this start was on its way: what stops its runs may not have seen this one.
      const now = yield* store.automation(automation.id);
      if (Option.isNone(now) || !now.value.on) {
        yield* finish(run, "It was switched off.");
        return { kind: "already" } satisfies Started;
      }
    }
    yield* (yield* Triggers).start(run);
    return { kind: "started", run } satisfies Started;
  });

export const onTriggerLive = implement(onTrigger, ({ input }) =>
  Effect.gen(function* triggered() {
    const log = yield* EvlogLogger;
    // Only the engine names an observer: a call by hand carries none and starts nothing.
    const watcher = watcherOf((yield* CurrentInvocation)?.observer);
    const store = yield* Store;
    const found =
      watcher === undefined
        ? Option.none<Automation>()
        : yield* store.automation(watcher.id);
    // A delivery for an earlier trigger was on its way when that changed: the new one sees what it
    // should see itself.
    if (
      Option.isNone(found) ||
      !found.value.on ||
      found.value.removed ||
      (found.value.watchedAs ?? found.value.revision) !== watcher?.revision
    ) {
      log.set({ automation: { skipped: "nothing to start" } });
      return { started: false };
    }
    const automation = found.value;
    const event = eventOf(automation.trigger, input ?? null);
    const now = yield* Clock.currentTimeMillis;
    if (event === undefined || isOld(automation, event, now)) {
      log.set({ automation: { skipped: "from before it watched" } });
      return { started: false };
    }
    const { kind } = yield* startRun(automation, event, "event");
    log.set({ automation: { start: kind } });
    return { started: kind === "started" };
  })
);

/** Runs that ended long ago go. */
const tidy = Effect.gen(function* tidyRuns() {
  const store = yield* Store;
  const { keepDays } = yield* settings.get;
  const before = (yield* Clock.currentTimeMillis) - keepDays * DAY;
  for (const automation of yield* store.automations) {
    for (const run of yield* store.over(automation.id)) {
      if (run.endedAt < before) {
        yield* store.forget(run);
      }
    }
  }
});

/** Runs the harness stopped before their end, for whatever reason, go on or are over. */
const lookAfterAll = Effect.gen(function* lookAfterRuns() {
  const store = yield* Store;
  const triggers = yield* Triggers;
  for (const automation of yield* store.automations) {
    for (const run of yield* store.live(automation.id)) {
      yield* Effect.gen(function* lookAfterOne() {
        if (isToStop(run, automation)) {
          yield* stop(run, SWITCHED_OFF);
        } else if (run.state === "running") {
          yield* lookAfter(run);
        } else {
          yield* triggers.start(run);
        }
      }).pipe(saidOnce(`looking after a run of ${automation.id}`));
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
    for (const run of yield* store.live(automation.id)) {
      if (run.state === "starting" && !isToStop(run, automation)) {
        yield* triggers.start(run);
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
        yield* lookAfterAll.pipe(
          saidOnce("looking after the automations' runs"),
          Effect.repeat(Schedule.spaced("1 minute")),
          Effect.forkScoped
        );
        yield* tidy.pipe(
          saidOnce("clearing old runs"),
          Effect.repeat(Schedule.spaced("1 hour")),
          Effect.forkScoped
        );
      })
    )
  )
);
