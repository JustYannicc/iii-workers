/* oxlint-disable max-classes-per-file -- the contracts' typed failures read best beside the contracts. */
// The contracts of automations the worker's page uses: see them, switch them, start them. Apart from
// the rest because a page may hold no other worker's function ids, and an example of an automation
// or what the harness is asked names many.
import * as Schema from "effect/Schema";
import { CallFailed, defineFunction } from "iii-effect/contract";
import { describeId } from "person-approval/contract";

import { DiagramSchema } from "../diagram-shapes.ts";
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

/** It does more than automations may on this engine, so it is not switched on or started. */
export class NotAllowedHere extends Schema.TaggedError<NotAllowedHere>()(
  "NotAllowedHere",
  { id: Schema.String, problems: Schema.Array(Schema.String) }
) {
  override get message() {
    return this.problems.join("\n");
  }
}

/** What was written into an automation in one chat is not for the agents of every other one. */
export class OnlyItsChat extends Schema.TaggedError<OnlyItsChat>()(
  "OnlyItsChat",
  { id: Schema.String }
) {
  override get message() {
    return `Only the page and the chat that made or last changed ${this.id} read the whole of it. apps::automations::list has its name, what starts it, what it calls and how it last ran: to change it, the person asks in that chat.`;
  }
}

/** Asked for by hand or by another automation, and no run was made. */
export class NotStarted extends Schema.TaggedError<NotStarted>()("NotStarted", {
  id: Schema.String,
  reason: Schema.Literals(["already", "tooMany", "notItsChat"]),
}) {
  override get message() {
    if (this.reason === "notItsChat") {
      return `Only the page and the chat that made or last changed ${this.id} may give it an event: start it without one, or ask in that chat`;
    }
    return this.reason === "already"
      ? `${this.id} already ran for that event_id`
      : `${this.id} started too often within an hour and was switched off: see whether it starts itself`;
  }
}

export const StoredAutomation = Schema.Struct({
  ...DefinitionSchema.fields,
  /** Connect's ids of the accounts one reads mail and the like from, by `service::name`. */
  accounts: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  changedAt: Schema.Finite,
  /** A checksum over its steps, trigger and accounts, made when it was saved with the person's yes. */
  confirmed: Schema.optionalKey(Schema.String),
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
  /** When that chat was made and which harness ran it then: another one under its id is not it. */
  savedInMade: Schema.optionalKey(
    Schema.Struct({ at: Schema.Finite, harness: Schema.String })
  ),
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

const RowFields = {
  description: Schema.String,
  id: Schema.String,
  leftOutUnavailable: Schema.optionalKey(Schema.Literal(true)),
  leftOut: Schema.optionalKey(
    Schema.Int.annotate({
      description:
        "How many items of it got no chat, or runs ended early, that the person was not told of yet.",
    })
  ),
  name: Schema.String,
  needsEvent: Schema.Boolean.annotate({
    description:
      "Its steps read what started it, so apps::automations::run needs an event for it.",
  }),
  on: Schema.Boolean,
  removed: Schema.Boolean,
  calls: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      description: "The functions its steps call.",
    })
  ),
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

/**
 * For the page alone. The chat's id is made of the automation's and the run's, so whoever has the run's
 * has the chat's: an agent gets neither.
 */
const RunIds = {
  /** The conversation that holds the run, where each step and its answer can be read. */
  chat: Schema.optionalKey(Schema.String),
  run: Schema.optionalKey(Schema.String),
};

export const RunRow = Schema.Struct({
  automation: Schema.String,
  ...RunIds,
  endedAt: Schema.optionalKey(Schema.Finite),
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

export const Id = Schema.String.annotate({
  description: "The automation's id, from apps::automations::list.",
});

export const listAutomations = defineFunction({
  callerBound: {
    no: "Only the page is shown what was written into an automation and which chat holds a run; everyone else gets the same list without it.",
  },
  description:
    "The person's automations: what starts each, whether it is on, when it last ran and what came of it. leftOutUnavailable means the count of missed chats and early ends could not be read.",
  error: CallFailed,
  id: "apps::automations::list",
  input: Schema.Struct({
    removed: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "true lists the ones taken out instead.",
      })
    ),
  }),
  output: Schema.Struct({
    automations: Schema.Array(Row),
    canSave: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Whether an agent may save one here, at once or once the person allows it. false: this engine's rules refuse apps::automations::save, so offer none. Absent: they did not answer in time.",
      })
    ),
  }),
  readOnly: true,
});

export const getAutomation = defineFunction({
  callerBound: true,
  description:
    "One automation whole: its definition, to read or to change and save again, its diagram and its latest 20 runs. runsLeft counts older saved runs. For the page and the chat that made or last changed it, a helper's included.",
  error: Schema.Union([NoSuchAutomation, OnlyItsChat, CallFailed]),
  id: "apps::automations::get",
  input: Schema.Struct({ id: Id }),
  output: Schema.Struct({
    automation: StoredAutomation,
    diagram: DiagramSchema,
    runs: Schema.Array(RunRow),
    runsLeft: Schema.Int,
  }),
  readOnly: true,
});

export const switchAutomation = defineFunction({
  callerBound: {
    no: "It is switched the same whoever asks; who asks decides only whether a refusal names the automation's steps.",
  },
  description:
    "Switches an automation on or off, or takes it out of the list (remove). One that was taken out comes back when it is switched on or off. Off and remove also stop its runs under way, those that wait for the person included; a call already made is not taken back.",
  error: Schema.Union([
    NoSuchAutomation,
    ChangedMeanwhile,
    NotAllowedHere,
    CallFailed,
  ]),
  approvalDescribe: describeId({ id: "apps::automations::switch" }),
  id: "apps::automations::switch",
  input: Schema.Struct({
    id: Id,
    to: Schema.Literals(["on", "off", "remove"]),
  }),
  onBehalf: "nobody_else",
  output: Schema.Struct({ on: Schema.Boolean, removed: Schema.Boolean }),
});

export const runAutomation = defineFunction({
  callerBound: {
    no: "Only the page and the chat that made it, an agent's in iii, may hand it an event. From anywhere else it starts the same whoever asks, and is kept as begun by nobody known.",
  },
  description:
    "Starts an automation now, switched on or not, and answers at once, without a result: that goes to the person. Its steps still ask the person where they would.",
  error: Schema.Union([
    NoSuchAutomation,
    NotAllowedHere,
    NotStarted,
    CallFailed,
  ]),
  approvalDescribe: describeId({ id: "apps::automations::run" }),
  id: "apps::automations::run",
  input: Schema.Struct({
    event: Schema.optionalKey(
      Schema.Json.annotate({
        description:
          "What the steps read as {{event…}}. For one started by an event, an object with that event's fields. Taken from the page and from the chat that made or last changed it, a helper's included; from everybody else it is refused.",
      })
    ),
    id: Id,
  }),
  onBehalf: "nobody_else",
  output: Schema.Struct(RunIds),
});
