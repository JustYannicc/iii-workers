// What an author declares: the stages a thing moves through, where each may go next, and the
// code each runs. The declaration is checked when the flow is defined and drawn by `diagram`.
import type { Duration, Effect } from "effect";
import type { IIIWorker, WireSchema } from "iii-effect";

import type { FlowPicture, FlowStage } from "./picture.ts";

/** Where a stage goes next, with fields of the record's data to change on the way. */
export interface Next<N extends string = string> {
  readonly to: N;
  readonly patch?: Readonly<Record<string, unknown>>;
}

/** Move to stage `to`, changing `patch`'s fields of the data. `to` must be one of the stage's `next`. */
export const goto = <const N extends string>(
  to: N,
  patch?: Readonly<Record<string, unknown>>
): Next<N> => (patch === undefined ? { to } : { patch, to });

/** What a stage's code knows besides the data. */
export interface Context {
  /** The record's key. */
  readonly key: string;
  /** How many times the record has entered a stage: 1 on the first, one more on every move. */
  readonly visit: number;
  /** This try of the stage on this visit, from 1. A try cut off by a crash counts. */
  readonly attempt: number;
  /**
   * The same on every try of this visit, and different on the next visit to the same stage:
   * pass it to an outside call that takes one, so a try repeated after a crash takes effect once.
   */
  readonly idempotencyKey: string;
}

/** A function a stage names as one it calls: its contract, or its id. */
export interface Called {
  readonly id: string;
  /** It changes nothing, so a call that ran may be made again. */
  readonly readOnly?: boolean | undefined;
}

/** A stage that does work: tried in the background, at most `attempts` times. */
export interface WorkStage<D, N extends string = string, R = never> {
  readonly label: string;
  readonly next: readonly N[];
  readonly run: (
    data: D,
    context: Context
  ) => Effect.Effect<Next<N>, unknown, R | IIIWorker>;
  /** How many records may be in this stage's `run` at once, across every record. Default 10. */
  readonly concurrency?: number;
  /** Tries in all before `onFail`. Default 3. */
  readonly attempts?: number;
  /** Pause before the second try, doubling after each. Default 1 second. */
  readonly backoff?: Duration.Input;
  /** Longest one try may run; it is cut off then and counts as failed. Default 10 minutes. */
  readonly timeout?: Duration.Input;
  /** Where a record goes after its last failed try. Without it the record stays, marked failed. */
  readonly onFail?: N;
  /** Asked before each try: false parks the record until `release` or a sweep finds it true. */
  readonly gate?: Effect.Effect<boolean, unknown, R | IIIWorker>;
  /** The functions `run` calls, so a page can say which apps this flow uses. Not enforced. */
  readonly calls?: readonly Called[];
}

/** A question for the person, as an ask stage gives it: handed to the flow's `askWith`. */
export interface Question {
  readonly title: string;
  readonly body?: string | undefined;
  readonly options: readonly string[];
}

/**
 * A question on its way to the person, as `askWith` receives it. `key` is the same if it is asked
 * again after a crash; the answer comes back by calling `answerWith` with
 * `{ key, choice, text? }`, `choice` one of `options` and `text` anything the person typed.
 */
export interface Asked {
  readonly key: string;
  readonly title: string;
  readonly body?: string;
  readonly options: readonly string[];
  readonly answerWith: string;
}

/** The person's answer. */
export interface Answer {
  readonly choice: string;
  readonly text?: string | undefined;
}

/** A stage that asks the person and waits, for days if need be. */
export interface AskStage<D, N extends string = string, R = never> {
  readonly label: string;
  readonly next: readonly N[];
  readonly ask: (data: D, context: Context) => Question;
  readonly answer: (data: D, answer: Answer) => Next<N>;
  /** Run once `after` the question if nobody answered; the question stays open. */
  readonly remind?: {
    readonly after: Effect.Effect<Duration.Input, unknown, R | IIIWorker>;
    /** `context.idempotencyKey` is the same if a crash makes it run again: a reminder is sent at least once. */
    readonly run: (
      data: D,
      context: Context
    ) => Effect.Effect<void, unknown, R | IIIWorker>;
    /** Longest one sending may run. Default 2 minutes. */
    readonly timeout?: Duration.Input;
    /**
     * `"at-least-once"` (the default): a sending that failed or was cut off is sent again, with the
     * same `idempotencyKey`, so a notice that honours keys takes effect once. `"at-most-once"`: the
     * reminder is marked sent before it goes, so after a crash or a lost answer it is not sent
     * again, and may be lost; for a notice that keeps no keys. Either way a call that found no
     * worker serving its function (it never ran) is tried again.
     */
    readonly delivery?: "at-least-once" | "at-most-once";
    /** The functions `run` calls. A call to one of these that finds no worker serving it never ran, and is tried again. */
    readonly calls?: readonly Called[];
  };
}

/**
 * A stage that waits until a time, then moves the record to `to`. `next` names where a call of
 * `moveTo` may take it before then (cancel, reschedule); it may name the stage itself.
 */
export interface WaitStage<D, N extends string = string, R = never> {
  readonly label: string;
  readonly to: N;
  readonly next?: readonly N[];
  /** When to move on, from the data and the time the record entered this stage. A time past is now. */
  readonly until: (
    data: D,
    enteredAt: Date
  ) => Date | Effect.Effect<Date, unknown, R | IIIWorker>;
}

/** A stage where a record ends. A record that ends is kept for `keepEnded`, then deleted. */
export type EndStage = "end";

export type Stage<D, N extends string = string, R = never> =
  | WorkStage<D, N, R>
  | AskStage<D, N, R>
  | WaitStage<D, N, R>
  | EndStage;

/** One record of a set, as the set's `done` sees it. */
export interface Member<D> {
  readonly key: string;
  readonly stage: string;
  readonly data: D;
  /** True when the record gave up in a work stage that names no `onFail`. */
  readonly failed: boolean;
}

/** New things to start: what a catch-up found since its cursor. */
export interface Found<D> {
  readonly items: readonly { readonly key: string; readonly data: D }[];
  /** Where the next catch-up starts. */
  readonly cursor: string;
}

export interface FlowOptions<D, S extends string, R> {
  /** Names the functions (`<id>::…`) and the state scopes (`flow.<id>…`). Keep it once records exist. */
  readonly id: string;
  /** The registry name of the worker that serves the flow: `manifest.name`. */
  readonly worker: string;
  readonly description: string;
  /** What each record keeps. Raise `version` when its shape changes, and say in `migrate` how older data becomes current. */
  readonly data: WireSchema<D>;
  readonly version?: number;
  /** Turns data written by an older `version` into the current shape. Throwing leaves the record as it is, reported. */
  readonly migrate?: (old: unknown, fromVersion: number) => D;
  readonly start: NoInfer<S>;
  readonly stages: Readonly<Record<S, Stage<D, NoInfer<S>, R>>>;
  /**
   * How a question of an ask stage reaches the person: a chat bridge, mail, a page. iii has no
   * stock place where a worker's question waits for a person (`approval-gate` holds only calls the
   * harness made for an agent), so the flow hands each question here. Required when a stage asks.
   */
  readonly askWith?: (
    question: Asked
  ) => Effect.Effect<void, unknown, R | IIIWorker>;
  /** Records started together with `startMany`: `done` runs when every one has ended or failed. */
  readonly set?: {
    readonly label: string;
    readonly done: (
      set: string,
      members: readonly Member<D>[],
      context: { readonly idempotencyKey: string }
    ) => Effect.Effect<void, unknown, R | IIIWorker>;
    /** Longest one `done` may run. Default 10 minutes. */
    readonly timeout?: Duration.Input;
  };
  /**
   * Looks for things the trigger missed (an event that arrived while the worker was down) and
   * starts them: from `cursor` (absent the first time), what is new and where to look next time.
   */
  readonly catchUp?: {
    readonly every?: Duration.Input;
    readonly poll: (
      cursor: string | undefined
    ) => Effect.Effect<Found<D>, unknown, R | IIIWorker>;
  };
  /** How long a record that ended is kept. Default 30 days; read on every sweep, so a setting works. */
  readonly keepEnded?: Effect.Effect<Duration.Input, unknown, R | IIIWorker>;
  /** How often the net looks at every record. Default every 30 seconds. */
  readonly sweep?: Duration.Input;
  /** Have the state worker write to disk before each write is acknowledged. Default true. */
  readonly flush?: boolean;
  /**
   * How long a try, a reminder or a set's close keeps others away after its process died: the
   * lease is renewed while the work runs. Default 30 seconds.
   */
  readonly leaseFor?: Duration.Input;
  /** How long one write to `state` keeps retrying before the step gives up. Default 1 minute. */
  readonly retryStateFor?: Duration.Input;
}

export const isWork = <D, R>(
  stage: Stage<D, string, R> | undefined
): stage is WorkStage<D, string, R> =>
  typeof stage === "object" && "run" in stage;
export const isAsk = <D, R>(
  stage: Stage<D, string, R> | undefined
): stage is AskStage<D, string, R> =>
  typeof stage === "object" && "ask" in stage;
export const isWait = <D, R>(
  stage: Stage<D, string, R> | undefined
): stage is WaitStage<D, string, R> =>
  typeof stage === "object" && "until" in stage;

/** The flow's own functions are `<id>::<name>`: a stage may not take one of these names. */
const RESERVED = new Set(["answer", "get", "list", "release", "sweep", "tick"]);

/** Every stage a stage may move to. */
const targetsOf = <D, R>(
  stage: Exclude<Stage<D, string, R>, "end">
): readonly string[] => {
  if (isWait(stage)) {
    return [stage.to, ...(stage.next ?? [])];
  }
  return isWork(stage) && stage.onFail !== undefined
    ? [...stage.next, stage.onFail]
    : stage.next;
};

/** Refuses a declaration whose moves name a stage that does not exist, or a stage named like the flow's own functions. */
export const checkDeclaration = <D, R>(
  id: string,
  start: string,
  stages: Readonly<Record<string, Stage<D, string, R>>>
) => {
  if (!(start in stages)) {
    throw new Error(`${id}: the start, "${start}", is not a stage`);
  }
  for (const [name, stage] of Object.entries(stages)) {
    if (RESERVED.has(name)) {
      throw new Error(
        `${id}: a stage may not be called "${name}": ${id}::${name} is one of the flow's own functions`
      );
    }
    if (stage === "end") {
      continue;
    }
    if (isWait(stage) && stage.to === name) {
      throw new Error(`${id}: wait stage ${name} moves on to itself`);
    }
    for (const to of targetsOf(stage)) {
      if (!(to in stages)) {
        throw new Error(
          `${id}: stage ${name} names "${to}", which is not a stage`
        );
      }
    }
  }
};

/** Whether `from` may move to `to`. */
export const mayMove = <D, R>(
  from: Stage<D, string, R> | undefined,
  to: string
) => from !== undefined && from !== "end" && targetsOf(from).includes(to);

const describe = <D, R>(
  stage:
    | WorkStage<D, string, R>
    | AskStage<D, string, R>
    | WaitStage<D, string, R>
) => {
  if (isWait(stage)) {
    return "waits until its time";
  }
  if (isAsk(stage)) {
    return stage.remind === undefined
      ? "asks the person"
      : "asks the person, reminds once";
  }
  const parts = ["work", `${stage.attempts ?? 3} tries`];
  if (stage.gate !== undefined) {
    parts.push("may park");
  }
  if (stage.onFail !== undefined) {
    parts.push(`then ${stage.onFail}`);
  }
  if (stage.calls !== undefined && stage.calls.length > 0) {
    parts.push(`calls ${stage.calls.map((spec) => spec.id).join(", ")}`);
  }
  return parts.join(", ");
};

/** The stages as text, with `at` marked: what `<id>::get` returns and a page can draw. */
export const diagram = <D, R>(options: {
  readonly id: string;
  readonly version: number;
  readonly start: string;
  readonly stages: Readonly<Record<string, Stage<D, string, R>>>;
  readonly setLabel?: string | undefined;
  readonly at?: string | undefined;
}) => {
  const mark = (name: string) => (name === options.at ? "  ← here" : "");
  const lines = [
    `${options.id} (data version ${options.version})`,
    `  starts at ${options.start}`,
  ];
  const ends: string[] = [];
  for (const [name, stage] of Object.entries(options.stages)) {
    if (stage === "end") {
      ends.push(`${name}${mark(name)}`);
      continue;
    }
    lines.push(
      `  ${name}: ${stage.label} (${describe(stage)}) → ${targetsOf(stage).join(" | ")}${mark(name)}`
    );
  }
  lines.push(`  ends: ${ends.join(", ")}`);
  if (options.setLabel !== undefined) {
    lines.push(`  when every record of a set has ended: ${options.setLabel}`);
  }
  return lines.join("\n");
};

/** A stage as data, for `picture`. */
const pictured = <D, R>(
  name: string,
  stage: Stage<D, string, R>
): FlowStage => {
  if (stage === "end") {
    return { calls: [], kind: "end", name, next: [] };
  }
  if (isWait(stage)) {
    return {
      calls: [],
      kind: "wait",
      label: stage.label,
      name,
      next: targetsOf(stage),
    };
  }
  if (isAsk(stage)) {
    return {
      calls: (stage.remind?.calls ?? []).map((spec) => spec.id),
      kind: "ask",
      label: stage.label,
      name,
      next: stage.next,
    };
  }
  const work: FlowStage = {
    calls: (stage.calls ?? []).map((spec) => spec.id),
    kind: "work",
    label: stage.label,
    name,
    next: stage.next,
  };
  return stage.onFail === undefined ? work : { ...work, on_fail: stage.onFail };
};

/** The declaration as data: what `<id>::get` carries on its metadata. */
export const picture = <D, R>(options: {
  readonly id: string;
  readonly description: string;
  readonly start: string;
  readonly stages: Readonly<Record<string, Stage<D, string, R>>>;
}): FlowPicture => ({
  description: options.description,
  id: options.id,
  stages: Object.entries(options.stages).map(([name, stage]) =>
    pictured(name, stage)
  ),
  start: options.start,
});
