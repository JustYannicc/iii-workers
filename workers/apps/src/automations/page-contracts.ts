/* oxlint-disable max-classes-per-file -- the contracts' typed failures read best beside the contracts. */
// The contracts of automations the worker's page uses: see them, switch them, start them. Apart from
// the rest because a page may hold no other worker's function ids, and an example of an automation
// or what the harness is asked names many.
import * as Schema from "effect/Schema";
import { CallFailed, defineFunction } from "iii-effect/contract";

import { DefinitionSchema } from "./definition.ts";

export class NoSuchAutomation extends Schema.TaggedError<NoSuchAutomation>()(
  "NoSuchAutomation",
  { id: Schema.String }
) {
  override get message() {
    return `There is no automation ${this.id}: apps::automations::list has them`;
  }
}

/** Somebody else changed it at the same moment. */
export class ChangedMeanwhile extends Schema.TaggedError<ChangedMeanwhile>()(
  "ChangedMeanwhile",
  { id: Schema.String }
) {
  override get message() {
    return `${this.id} was changed at the same moment: read it again, then change it`;
  }
}

/** Asked for by hand or by another automation, and no run was made. */
export class NotStarted extends Schema.TaggedError<NotStarted>()("NotStarted", {
  id: Schema.String,
  reason: Schema.Literals(["already", "tooMany"]),
}) {
  override get message() {
    return this.reason === "already"
      ? `${this.id} already ran for that event_id`
      : `${this.id} started too often within an hour and was switched off: see whether it starts itself`;
  }
}

export const StoredAutomation = Schema.Struct({
  ...DefinitionSchema.fields,
  changedAt: Schema.Finite,
  createdAt: Schema.Finite,
  id: Schema.String,
  /** Whether what starts it is watched. Off, it still runs by hand. */
  on: Schema.Boolean,
  /** Taken out of the list; `apps::automations::switch` brings it back. */
  removed: Schema.Boolean,
  /** One more on every change. */
  revision: Schema.Int,
  /** The chat whose agent saved it last, so its runs can be held to no more than that chat may. */
  savedIn: Schema.optionalKey(Schema.String),
  /** Since when it watches what it watches: what happened before is not its business. */
  since: Schema.optionalKey(Schema.Finite),
  /** When it was last switched off or removed: a run from before that is to end. */
  stoppedAt: Schema.optionalKey(Schema.Finite),
  /** The revision its trigger is from: a change of anything else leaves what watches in place. */
  watchedAs: Schema.optionalKey(Schema.Int),
  /** Why the worker itself switched it off. */
  stoppedBecause: Schema.optionalKey(Schema.String),
});
export type Automation = typeof StoredAutomation.Type;

const notRead = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(
    schema.annotate({
      description:
        "Only what apps::automations::get says of it: it can be left in, and changes nothing.",
    })
  );
/** What `get` says beside the definition, so that a save takes it back as it came, and reads none of it. */
export const GET_SAYS_TOO = {
  changedAt: notRead(Schema.Finite),
  createdAt: notRead(Schema.Finite),
  removed: Schema.optionalKey(
    Schema.Boolean.check(
      Schema.makeFilter(
        (removed) =>
          !removed ||
          "a save neither removes an automation nor brings one back: apps::automations::switch does"
      )
    ).annotate({
      description:
        "Only what apps::automations::get says of it, and never true: apps::automations::switch removes an automation and brings it back.",
    })
  ),
  savedIn: notRead(Schema.String),
  since: notRead(Schema.Finite),
  stoppedAt: notRead(Schema.Finite),
  stoppedBecause: notRead(Schema.String),
  watchedAs: notRead(Schema.Int),
};

const RowFields = {
  description: Schema.String,
  id: Schema.String,
  name: Schema.String,
  needsEvent: Schema.Boolean.annotate({
    description:
      "Its steps read what started it, so apps::automations::run needs an event for it.",
  }),
  on: Schema.Boolean,
  removed: Schema.Boolean,
  startedBy: Schema.String.annotate({
    description:
      "What starts it: an event's id, times with their zone, or by hand.",
  }),
  stoppedBecause: Schema.optionalKey(Schema.String),
};

const RunState = Schema.Literals([
  "starting",
  "running",
  "waitingForYou",
  "done",
  "failed",
  "stopped",
]);

export const RunRow = Schema.Struct({
  automation: Schema.String,
  /** The conversation that holds the run, where each step and its answer can be read. */
  chat: Schema.String,
  endedAt: Schema.optionalKey(Schema.Finite),
  run: Schema.String,
  startedAt: Schema.Finite,
  state: RunState,
  why: Schema.optionalKey(
    Schema.String.annotate({ description: "Why it failed, and at which step." })
  ),
});

const Row = Schema.Struct({
  ...RowFields,
  lastRun: Schema.optionalKey(
    RunRow.annotate({
      description:
        "Its latest run and what came of it; absent when it never ran.",
    })
  ),
});

const Diagram = Schema.Struct({
  edges: Schema.Array(
    Schema.Struct({
      from: Schema.String,
      label: Schema.optionalKey(Schema.String),
      to: Schema.String,
    })
  ),
  nodes: Schema.Array(
    Schema.Struct({
      app: Schema.optionalKey(Schema.String),
      detail: Schema.optionalKey(Schema.String),
      id: Schema.String,
      kind: Schema.Literals([
        "app",
        "call",
        "choice",
        "end",
        "reacts",
        "step",
        "trigger",
      ]),
      title: Schema.String,
    })
  ),
});

export const Id = Schema.String.annotate({
  description: "The automation's id, from apps::automations::list.",
});

export const listAutomations = defineFunction({
  description:
    "The person's automations: what starts each, whether it is on, when it last ran and what came of it.",
  error: CallFailed,
  id: "apps::automations::list",
  input: Schema.Struct({
    removed: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "true lists the ones taken out instead.",
      })
    ),
  }),
  output: Schema.Struct({ automations: Schema.Array(Row) }),
  readOnly: true,
});

export const getAutomation = defineFunction({
  description:
    "One automation whole: its definition, to read or to change and save again, its diagram and its latest runs.",
  error: Schema.Union([NoSuchAutomation, CallFailed]),
  id: "apps::automations::get",
  input: Schema.Struct({ id: Id }),
  output: Schema.Struct({
    automation: StoredAutomation,
    diagram: Diagram,
    runs: Schema.Array(RunRow),
  }),
  readOnly: true,
});

export const switchAutomation = defineFunction({
  description:
    "Switches an automation on or off, or takes it out of the list (remove). One that was taken out comes back when it is switched on or off. Off and remove also stop its runs under way, those that wait for the person included; a call already made is not taken back.",
  error: Schema.Union([NoSuchAutomation, ChangedMeanwhile, CallFailed]),
  id: "apps::automations::switch",
  input: Schema.Struct({
    id: Id,
    to: Schema.Literals(["on", "off", "remove"]),
  }),
  onBehalf: "nobody_else",
  output: Schema.Struct({ on: Schema.Boolean, removed: Schema.Boolean }),
});

export const runAutomation = defineFunction({
  description:
    "Starts an automation now, switched on or not, and answers at once with the run. Its steps still ask the person where they would.",
  error: Schema.Union([NoSuchAutomation, NotStarted, CallFailed]),
  id: "apps::automations::run",
  input: Schema.Struct({
    event: Schema.optionalKey(
      Schema.Json.annotate({
        description:
          "What the steps read as {{event…}}. For one started by an event, an object with that event's fields.",
      })
    ),
    id: Id,
  }),
  onBehalf: "nobody_else",
  output: Schema.Struct({ chat: Schema.String, run: Schema.String }),
});
