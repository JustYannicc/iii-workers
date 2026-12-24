/* oxlint-disable max-classes-per-file -- the contracts' typed failures read best beside the contracts. */
// What the worker offers for automations: write one, look at it, switch it, start it, see its runs.
import * as Schema from "effect/Schema";
import { CallFailed, defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";

import { DefinitionSchema } from "./definition.ts";
import { ChangedMeanwhile, Id, NoSuchAutomation } from "./page-contracts.ts";

export {
  ChangedMeanwhile,
  getAutomation,
  listAutomations,
  NoSuchAutomation,
  NotStarted,
  runAutomation,
  RunRow,
  StoredAutomation,
  switchAutomation,
} from "./page-contracts.ts";
export type { Automation } from "./page-contracts.ts";

/** The definition cannot work as written; every problem at once, so one correction is enough. */
export class NotSaved extends Schema.TaggedError<NotSaved>()("NotSaved", {
  problems: Schema.Array(Schema.String),
}) {
  override get message() {
    return `Nothing was saved. ${this.problems.join(" ")}`;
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
    "Saves an automation the person described: what starts it and the steps it takes. The person may be asked to confirm it first. Then it works at once, with no deployment, and stays after a restart. A call in it that sends, spends, deletes for good or changes something at home waits for the person's yes on every run, as an agent's own call does. Give an id to change one that exists.",
  error: Schema.Union([
    NotSaved,
    NoSuchAutomation,
    ChangedMeanwhile,
    CallFailed,
  ]),
  // It belongs in the deployment's always_ask: a saved mistake goes on by itself, long after the chat.
  approvalDescribe: describeId({ id: "apps::automations::save" }),
  id: "apps::automations::save",
  takesMore:
    "What apps::automations::get answers can be changed and saved again, with all it says of it.",
  input: Schema.Struct({
    ...DefinitionSchema.fields,
    id: Schema.optionalKey(Id),
    on: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Whether it starts by itself from now on. Left out, a new one is on and one that exists stays as it is, off or removed ones too.",
      })
    ),
    revision: Schema.optionalKey(
      Schema.Int.annotate({
        description:
          "The revision apps::automations::get answered: the save is refused when somebody changed or switched it since.",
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
    mayStartForOlder: Schema.Boolean.annotate({
      description:
        "true: what starts it does not always say when it happened, so at first it may also run for changes from before it was switched on. Tell the person.",
    }),
    on: Schema.Boolean,
    watching: Schema.Boolean.annotate({
      description:
        "false: what starts it did not answer yet, so it starts nothing until that app is back. Tell the person which.",
    }),
  }),
});
export const describeSave = describeContract(saveAutomation);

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
  takesMore: "The engine adds its own fields to what an observer gets.",
  input: Schema.Struct({ input: Schema.optionalKey(Schema.Json) }),
  internal: true,
  onBehalf: "nobody_else",
  output: Schema.Struct({ started: Schema.Boolean }),
});
