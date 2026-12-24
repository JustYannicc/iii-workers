// What makes an app act by itself: schedules, web addresses, other apps' events and queues, each
// with what the app then does.
import { Option, Schema } from "effect";
import { declaredCron } from "iii-effect-adapters/schedule";

import type { ListedFunction, ListedObserver } from "./engine.ts";
import { functionOf, ownerOf, refTo, titleOf } from "./lookup.ts";
import type { Index, Ref } from "./lookup.ts";
import type { EventStart, ScheduleStart, Starts } from "./shapes.ts";
import { nextOf, parseCron, whenOf } from "./when.ts";
import { eventTitle, firstSentence } from "./words.ts";

const TICK = "cron::on-tick";
const REQUEST = "http::on-request";
const MESSAGE = "queue::on-message";
const OWN_KINDS = new Set([TICK, REQUEST, MESSAGE]);

const tickArgs = Schema.decodeUnknownOption(
  Schema.Struct({ expression: Schema.String })
);
const requestArgs = Schema.decodeUnknownOption(
  Schema.Struct({
    method: Schema.optionalKey(Schema.String),
    path: Schema.String,
  })
);
const messageArgs = Schema.decodeUnknownOption(
  Schema.Struct({ topic: Schema.String })
);

/** A function's description, without the Cron a job's has after it. */
export const describedAs = (fn: ListedFunction | undefined): string => {
  const description = fn?.description ?? "";
  return (declaredCron(description)?.said ?? description).trim();
};

/** The function a start runs, and what it then does. */
const running = (index: Index, target: Ref) => {
  const fn = functionOf(index, target);
  const said = firstSentence(describedAs(fn));
  return {
    function_id: target.function_id,
    what: said === "" ? titleOf(fn, target.function_id) : said,
  };
};

/** A flow's own timer, which only looks for what a crash left: no schedule a person set. */
export const netsOf = (index: Index, app: string): ReadonlySet<string> =>
  new Set((index.flows.get(app) ?? []).map(({ id }) => `${id}::tick`));

/** A schedule as it was found, by the cron worker's list or an observer of its ticks. */
interface Found {
  readonly target: Ref;
  readonly expression: string | undefined;
  readonly timezone?: string | undefined;
  readonly nextAt?: number | undefined;
  readonly paused?: boolean;
  /** The name of one a person saved. */
  readonly saved?: string | undefined;
}

const scheduleOf = (index: Index, found: Found): ScheduleStart => {
  const description = functionOf(index, found.target)?.description ?? "";
  // The job's own Cron, which what it observes can be wider than; else the expression as it runs.
  const own =
    found.saved === undefined ? declaredCron(description)?.cron : undefined;
  const cron = own ?? parseCron(found.expression ?? "", found.timezone);
  const computed =
    cron === undefined ? undefined : nextOf(cron, index.snapshot.at);
  const next = own === undefined ? (found.nextAt ?? computed) : computed;
  const start: ScheduleStart = {
    ...running(index, found.target),
    when: cron === undefined ? "At set times" : whenOf(cron),
  };
  const named =
    found.saved === undefined ? start : { ...start, name: found.saved };
  if (found.paused === true) {
    return { ...named, paused: true };
  }
  return next === undefined ? named : { ...named, next_at: next };
};

const listedSchedules = (index: Index, app: string): readonly Found[] =>
  (index.scheduled.get(app) ?? []).map((schedule) => ({
    expression: schedule.expression ?? undefined,
    nextAt: schedule.next_at ?? undefined,
    paused: schedule.enabled === false,
    saved:
      schedule.origin === "saved" ? (schedule.name ?? undefined) : undefined,
    target: {
      function_id: schedule.target?.function_id ?? "",
      namespace: schedule.target?.namespace,
    },
    timezone: schedule.timezone ?? undefined,
  }));

const observedSchedules = (
  observers: readonly ListedObserver[]
): readonly Found[] =>
  observers.flatMap(({ args, function_id, target }) =>
    function_id === TICK
      ? [
          {
            expression: Option.getOrUndefined(tickArgs(args))?.expression,
            target,
          },
        ]
      : []
  );

const eventStartsOf = (
  index: Index,
  app: string,
  observers: readonly ListedObserver[]
): readonly EventStart[] => {
  // Several observers of one event that run the same function are one reaction.
  const starts = new Map<string, EventStart>();
  for (const observer of observers) {
    const { function_id: event, target } = observer;
    const from = ownerOf(index, observer);
    if (!OWN_KINDS.has(event) && from.name !== app) {
      starts.set(`${event} ${target.function_id}`, {
        ...running(index, target),
        event,
        from: refTo(from.name),
        installed: from.installed,
        title: titleOf(functionOf(index, observer), event, eventTitle),
      });
    }
  }
  return [...starts.values()];
};

/** Everything that makes `app` act by itself. */
export const startsOf = (index: Index, app: string): Starts => {
  const observers = index.reacting.get(app) ?? [];
  const nets = netsOf(index, app);
  const schedules =
    index.snapshot.schedules === undefined
      ? observedSchedules(observers)
      : listedSchedules(index, app);
  return {
    events: eventStartsOf(index, app, observers),
    queues: observers.flatMap(({ args, function_id, target }) =>
      function_id === MESSAGE
        ? Option.toArray(messageArgs(args)).map(({ topic }) => ({
            ...running(index, target),
            topic,
          }))
        : []
    ),
    schedules: schedules
      .filter(({ target }) => !nets.has(target.function_id))
      .map((found) => scheduleOf(index, found)),
    web_addresses: observers.flatMap(({ args, function_id, target }) =>
      function_id === REQUEST
        ? Option.toArray(requestArgs(args)).map(({ method = "GET", path }) => ({
            ...running(index, target),
            method: method.toUpperCase(),
            path,
          }))
        : []
    ),
  };
};
