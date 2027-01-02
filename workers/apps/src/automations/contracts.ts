/* oxlint-disable max-classes-per-file -- the contracts' typed failures read best beside the contracts. */
// What the worker offers for automations: write one, look at it, switch it, start it, see its runs.
import * as Schema from "effect/Schema";
import { CallFailed, defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";

import { DefinitionSchema } from "./definition.ts";
import {
  ChangedMeanwhile,
  Id,
  NoSuchAutomation,
  runAutomation,
  switchAutomation,
} from "./page-contracts.ts";

export {
  ChangedMeanwhile,
  getAutomation,
  listAutomations,
  NoSuchAutomation,
  NotAllowedHere,
  NotStarted,
  OnlyItsChat,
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
  description: "Tells you about each invoice that arrives.",
  name: "Invoices",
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
          function: "notify::send",
          id: "tell",
          kind: "call",
          title: "Tell me",
          with: { body: "{{mail.subject}}", title: "An invoice arrived" },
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
    "Makes something happen by itself, as the person described it: every morning at 8, every weekday, on a daily or weekly schedule, or whenever something new arrives. Saves it as an automation: what starts it (a time, an event, or only by hand) and the steps it takes. Use it for this, when its steps can be written down beforehand, instead of harness::observe or a cron schedule: those are for waking an agent in its own chat, and for a schedule a worker sets or a person saves in cron. The person may be asked to confirm it first. Then it works at once, with no deployment, and stays after a restart. Unless this worker's settings allow more, its steps only read, and tell the person with notify::send; a call that sends, spends, deletes for good or changes something at home, where allowed, waits for the person's yes on every run. To change one that exists, give its id and revision and all of it, as apps::automations::get answers it: what is left out is gone.",
  error: Schema.Union([
    NotSaved,
    NoSuchAutomation,
    ChangedMeanwhile,
    CallFailed,
  ]),
  // It belongs in the deployment's always_ask: a saved mistake goes on by itself, long after the chat.
  approvalDescribe: describeId({ id: "apps::automations::save" }),
  callerBound: {
    no: "Only an agent's chat in iii is kept with it, as where it was saved; anyone else's automation is saved the same, without one.",
  },
  id: "apps::automations::save",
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
          "The revision apps::automations::get answered. A change needs it, and is refused when somebody changed or switched the automation since.",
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

/** A step whose arguments are not the ones its function lists. */
const Misfit = Schema.Struct({
  automation: Id,
  function: Schema.String,
  missing: Schema.Array(Schema.String).annotate({
    description: "The arguments the function needs and the step does not give.",
  }),
  notListed: Schema.Array(Schema.String).annotate({
    description:
      "The arguments the step gives and the function's schema does not list. Its schema need not say whether the function refuses one, leaves it out or uses it.",
  }),
  on: Schema.Boolean.annotate({
    description: "Whether the automation starts by itself.",
  }),
  step: Schema.String.annotate({ description: "The step's id." }),
  underWay: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "A run under way has this step: it goes on with the steps it started with, whatever was corrected since. Absent for the automation as it is saved.",
    })
  ),
});

export const checkAutomations = defineFunction({
  description:
    "Looks through the saved automations and the runs under way for steps whose function would not take their arguments: names each argument the function does not list and each it needs and does not get. For after a worker was changed. Names only, never a value; it changes nothing.",
  error: CallFailed,
  id: "apps::automations::check",
  input: Schema.Struct({}),
  output: Schema.Struct({
    automations: Schema.Int.annotate({
      description:
        "How many automations were looked at: on and off, not the ones taken out.",
    }),
    runs: Schema.Int.annotate({
      description: "How many runs under way were looked at.",
    }),
    steps: Schema.Array(Misfit),
    unjudged: Schema.Array(
      Schema.Struct({
        function: Schema.String,
        why: Schema.Literals(["not_there", "lists_none"]),
      })
    ).annotate({
      description:
        "The functions no step could be held to. not_there: it is not on this engine now. lists_none: its schema names no arguments at its top.",
    }),
  }),
  readOnly: true,
});

export const describeSave = describeContract(saveAutomation);
export const describeSwitch = describeContract(switchAutomation);
export const describeRun = describeContract(runAutomation);

export const think = defineFunction({
  description:
    "Asks the model from the worker's settings for a few named texts. Only a step of a running automation can call it.",
  callerBound: true,
  error: NoAnswer,
  id: "apps::think",
  input: Schema.Struct({
    answer: Schema.Record(Schema.String, Schema.String),
    prompt: Schema.String,
  }),
  onBehalf: "nobody_else",
  output: Schema.Record(Schema.String, Schema.String),
});

/** `apps::tell` sent nothing: nobody asked who may, or there is no way to the person. */
export class NotTold extends Schema.TaggedError<NotTold>()("NotTold", {
  reason: Schema.String,
}) {
  override get message() {
    return this.reason;
  }
}

export const tell = defineFunction({
  callerBound: true,
  description:
    "Sends a running automation's message to the person, under the automation's name. A run calls it where a step says notify::send; what it sends is worked out from that step again, never taken from the caller, and nobody else gets an answer.",
  error: Schema.Union([NotTold, CallFailed]),
  id: "apps::tell",
  input: Schema.Struct({
    body: Schema.optionalKey(Schema.Json),
    title: Schema.optionalKey(Schema.Json),
  }).annotate({
    description:
      "What the run's chat shows of it. It decides nothing: the step does.",
  }),
  onBehalf: "sends_to_person",
  output: Schema.Struct({
    note: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Why it was not sent, or that it may arrive later or not at all.",
      })
    ),
    told: Schema.Boolean,
  }),
});

/** `apps::start-chat` started nothing: no step of a run asked. */
export class NoChat extends Schema.TaggedError<NoChat>()("NoChat", {
  reason: Schema.String,
}) {
  override get message() {
    return this.reason;
  }
}

export const startChat = defineFunction({
  callerBound: true,
  description:
    "Starts a chat with an agent that can call nothing, about one item of a running automation. A run calls it for its chat step; the task and the text are worked out from that step again, never taken from the caller, and nobody else gets a chat.",
  error: Schema.Union([NoChat, CallFailed]),
  id: "apps::start-chat",
  input: Schema.Struct({
    about: Schema.optionalKey(Schema.Json),
  }).annotate({
    description:
      "What the run's chat shows of it. It decides nothing: the step does.",
  }),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    chat: Schema.optionalKey(Schema.String),
    note: Schema.optionalKey(
      Schema.String.annotate({ description: "Why there is no chat." })
    ),
    started: Schema.Boolean,
  }),
});

/** Where the engine says that somebody gave a chat full access. */
export const onAccess = defineFunction({
  callerBound: {
    no: "It writes one fixed sentence into a chat this worker started, once, whoever calls; nothing is kept of the caller.",
  },
  description:
    "Writes once into a chat an automation started, when it gets full access, that somebody else's text is in it.",
  error: CallFailed,
  id: "apps::on-access",
  input: Schema.Struct({ input: Schema.optionalKey(Schema.Json) }),
  internal: true,
  onBehalf: "nobody_else",
  output: Schema.Struct({ noted: Schema.Boolean }),
});

/**
 * The harness's hook before a turn and before a call, for the chats of runs and those runs start alone.
 * It is no private function: the engine takes none as an observer's target.
 */
export const holdChat = defineFunction({
  description:
    "Holds a chat an automation started to calling nothing, and a run's own chat to the calls the run makes. The harness asks it before each turn and call of these chats; it decides nothing for anybody else.",
  id: "apps::hold-chat",
  input: Schema.Struct({
    agent_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
    call: Schema.optionalKey(Schema.Struct({ id: Schema.String })),
    point: Schema.String,
    session_id: Schema.String,
  }),
  internal: true,
  output: Schema.Struct({
    decision: Schema.Literals(["continue", "deny"]),
    reason: Schema.optionalKey(Schema.String),
  }),
  readOnly: true,
});

/**
 * For agent-guard, which refuses what reads a person's services in a turn no person began. A run has no
 * model: the person confirmed which functions it calls when it was saved. The harness's hook names the
 * call; whether it is a run's own is told from this worker's record alone.
 */
export const openStep = defineFunction({
  callerBound: true,
  description:
    "Whether a call is the open step of a running automation that reads mail, tickets or a calendar and then only tells the person, for agent-guard alone. Yes once for each call; everybody else, and every doubt, gets no.",
  id: "apps::automations::open-step",
  input: Schema.Struct({
    arguments: Schema.Json,
    function_call_id: Schema.String,
    function_id: Schema.String,
    namespace: Schema.optionalKey(Schema.NullOr(Schema.String)),
    session_id: Schema.String,
    turn_id: Schema.String,
  }),
  internal: true,
  output: Schema.Union([
    Schema.Struct({ open: Schema.Literal(false) }),
    Schema.Struct({
      automation: Schema.String,
      only_reads: Schema.Boolean,
      open: Schema.Literal(true),
      revision: Schema.Int,
    }),
  ]),
  readOnly: true,
});

/** Where the engine delivers what automations watch. */
export const onTrigger = defineFunction({
  callerBound: true,
  description:
    "Takes what an automation watches and starts its run. Only the engine's own delivery starts anything.",
  error: CallFailed,
  id: "apps::on-trigger",
  input: Schema.Struct({ input: Schema.optionalKey(Schema.Json) }),
  internal: true,
  onBehalf: "nobody_else",
  output: Schema.Struct({ started: Schema.Boolean }),
});
