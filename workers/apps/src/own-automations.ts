// The automations this worker keeps, as apps: they are no worker of their own, so the engine does
// not know them. Each is shown from its definition, which is all it does.
import { Clock, Effect, Option } from "effect";
import { saidOnce } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import type { Automation as Saved } from "./automations/contracts.ts";
import { diagramOf } from "./automations/diagram.ts";
import { lastRunShown } from "./automations/runs.ts";
import { Store } from "./automations/store.ts";
import { cronOf } from "./automations/triggers.ts";
import type { App, Starts } from "./shapes.ts";
import { nextOf, whenOf } from "./when.ts";
import { appTitle, eventTitle } from "./words.ts";

const NOTHING: Starts = {
  events: [],
  queues: [],
  schedules: [],
  web_addresses: [],
};
const RUNS = "apps::automations::run";

const startsOf = ({ on, trigger }: Saved, now: number): Starts => {
  const runs = { function_id: RUNS, what: "Takes its steps" };
  if (trigger.kind === "event") {
    const app = trigger.event.split("::")[0] ?? "";
    return {
      ...NOTHING,
      events: [
        {
          ...runs,
          event: trigger.event,
          from: { app, title: appTitle(app) },
          installed: true,
          paused: !on,
          title: eventTitle(trigger.event),
        },
      ],
    };
  }
  const cron = trigger.kind === "schedule" ? cronOf(trigger) : undefined;
  if (cron === undefined) {
    return NOTHING;
  }
  const schedule = { ...runs, paused: !on, when: whenOf(cron) };
  const next = on ? nextOf(cron, now) : undefined;
  return {
    ...NOTHING,
    schedules: [next === undefined ? schedule : { ...schedule, next_at: next }],
  };
};

const appOf = (automation: Saved, now: number): App => ({
  app: automation.id,
  automations: [],
  description: automation.description,
  diagrams: [{ diagram: diagramOf(automation), title: automation.name }],
  events: [],
  kind: "automation",
  on: automation.on,
  part_of_iii: false,
  starts: startsOf(automation, now),
  title: automation.name,
  tools: [],
});

const shown = (automation: Saved) =>
  Effect.gen(function* showOne() {
    const app = appOf(automation, yield* Clock.currentTimeMillis);
    return Option.match(yield* lastRunShown(automation.id), {
      onNone: () => app,
      onSome: (lastRun) => ({ ...app, lastRun }),
    });
  });

/** One automation kept here, as an app; none when there is none of that id. */
export const ownAutomation = (id: string) =>
  Effect.gen(function* readOne() {
    const found = yield* (yield* Store).automation(id);
    return Option.isSome(found) && !found.value.removed
      ? Option.some(yield* shown(found.value))
      : Option.none<App>();
  }).pipe(saidOnce("reading a saved automation"), Effect.map(Option.flatten));

/** Every automation kept here, as an app. `apps::list` shows them beside the rest. */
export const ownAutomations: Effect.Effect<
  readonly App[],
  never,
  IIIWorker | Store
> = Effect.gen(function* readOwn() {
  const all = yield* (yield* Store).automations;
  return yield* Effect.forEach(
    all.filter(({ removed }) => !removed),
    shown,
    { concurrency: 50 }
  );
}).pipe(
  // The engine's apps are still shown when these cannot be read.
  saidOnce("reading the saved automations"),
  Effect.map(Option.getOrElse((): readonly App[] => []))
);
