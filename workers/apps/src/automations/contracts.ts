/* oxlint-disable max-classes-per-file -- the contracts' typed failures read best beside the contracts. */
// What the worker offers for automations: write one, look at it, switch it, start it, see its runs.
import * as Schema from "effect/Schema";
import { CallFailed, defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";

import { DefinitionSchema } from "./definition.ts";

/** The definition cannot work as written; every problem at once, so one correction is enough. */
export class NotSaved extends Schema.TaggedError<NotSaved>()("NotSaved", {
  problems: Schema.Array(Schema.String),
}) {
  override get message() {
    return `Nothing was saved. ${this.problems.join(" ")}`;
  }
}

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

/** `apps::think` had no model to ask, or it did not answer. */
export class NoAnswer extends Schema.TaggedError<NoAnswer>()("NoAnswer", {
  reason: Schema.String,
}) {
  override get message() {
    return this.reason;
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
  /** Why the worker itself switched it off. */
  stoppedBecause: Schema.optionalKey(Schema.String),
});
export type Automation = typeof StoredAutomation.Type;

const Row = Schema.Struct({
  description: Schema.String,
  id: Schema.String,
  name: Schema.String,
  on: Schema.Boolean,
  removed: Schema.Boolean,
  startedBy: Schema.String.annotate({
    description:
      "What starts it: an event's id, times with their zone, or by hand.",
  }),
  stoppedBecause: Schema.optionalKey(Schema.String),
});

const RunState = Schema.Literals([
  "starting",
  "running",
  "waitingForYou",
  "done",
  "failed",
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

const Id = Schema.String.annotate({
  description: "The automation's id, from apps::automations::list.",
});

/** What an agent sees beside the input's schema: a whole automation, to write its own after. */
export const EXAMPLE = {
  description: "Turns each invoice that arrives into a task.",
  name: "Invoices to tasks",
  steps: [
    {
      function: "gmail::messages::read",
      id: "mail",
      kind: "call",
      title: "Read the mail",
      with: { account: "{{event.account}}", id: "{{event.message_id}}" },
    },
    {
      id: "invoice",
      kind: "if",
      title: "Is it an invoice?",
      when: { contains: "invoice", value: "{{mail.subject}}" },
      yes: [
        {
          function: "todoist::tasks::create",
          id: "task",
          kind: "call",
          title: "Add a task",
          with: { content: "Pay: {{mail.subject}}" },
        },
      ],
    },
  ],
  trigger: {
    event: "gmail::on-message-received",
    kind: "event",
    where: { place: "inbox" },
  },
} as const;

export const saveAutomation = defineFunction({
  description:
    "Saves an automation the person described: what starts it and the steps it takes. It works at once, with no deployment, and stays after a restart. A call in it that sends, spends, deletes for good or changes something at home waits for the person's yes on every run, as an agent's own call does. Give an id to change one that exists.",
  error: Schema.Union([
    NotSaved,
    NoSuchAutomation,
    ChangedMeanwhile,
    CallFailed,
  ]),
  // A deployment that wants every new automation confirmed puts this in the gate's always_ask.
  approvalDescribe: describeId({ id: "apps::automations::save" }),
  id: "apps::automations::save",
  input: Schema.Struct({
    ...DefinitionSchema.fields,
    id: Schema.optionalKey(Id),
    on: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Whether it starts by itself from now on. Left out, a new one is on and one that exists stays as it is.",
      })
    ),
  }).annotate({ examples: [EXAMPLE] }),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    asksFirst: Schema.Array(Schema.String).annotate({
      description:
        "The functions in it that wait for the person's yes on every run. Tell the person.",
    }),
    id: Schema.String,
    on: Schema.Boolean,
    watching: Schema.Boolean.annotate({
      description:
        "false: what starts it did not answer yet, so it starts nothing until that app is back. Tell the person which.",
    }),
  }),
});
export const describeSave = describeContract(saveAutomation);

export const listAutomations = defineFunction({
  description:
    "The person's automations, with what starts each and whether it is on.",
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
    "Switches an automation on or off, or takes it out of the list (remove). One that was taken out comes back when it is switched on or off. Runs already under way go on.",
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

export const think = defineFunction({
  description:
    "Asks the model from the worker's settings for a few named texts. Only a step of a running automation can call it.",
  error: NoAnswer,
  id: "apps::think",
  input: Schema.Struct({
    answer: Schema.Record(Schema.String, Schema.String),
    prompt: Schema.String,
  }),
  onBehalf: "nobody_else",
  output: Schema.Record(Schema.String, Schema.String),
});

/** Where the engine delivers what automations watch. */
export const onTrigger = defineFunction({
  description:
    "Takes what an automation watches and starts its run. Only the engine's own delivery starts anything.",
  error: CallFailed,
  id: "apps::on-trigger",
  input: Schema.Struct({ input: Schema.optionalKey(Schema.Json) }),
  internal: true,
  onBehalf: "nobody_else",
  output: Schema.Struct({ started: Schema.Boolean }),
});
