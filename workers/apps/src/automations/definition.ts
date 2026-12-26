// An automation as data: what starts it and the steps it takes. A person reads it, an agent writes
// it, and the diagram is drawn from it, so nothing it does is hidden in code.
//
// Inside a step's texts `{{path}}` stands for something known by then: `event` is what started the
// run, `<step id>` is what that step answered, and inside `each` the name in `as` is the current
// item. A text that is only `{{path}}` becomes the value itself, whatever its type. `{{path?}}` may
// be missing: it becomes null alone, and nothing inside a longer text. `{{path|time}}` and
// `{{path|date}}` take 09:30 or 2026-01-31 out of a timestamp.
import * as Schema from "effect/Schema";

/** A step's id: a word its result is known by. */
const StepId = Schema.String.check(
  Schema.isPattern(/^[a-z][a-zA-Z0-9]{0,39}$/u)
).annotate({
  description:
    "A short word such as mail or reply. Later steps read this step's result as {{mail.subject}}.",
});

const Title = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(120)
).annotate({
  description:
    "What the step does, in plain words for the person, such as Read the mail.",
});

const common = { id: StepId, title: Title };

/** One comparison, or several: `all` must hold, or one of `any`. */
export interface Condition {
  readonly value?: Schema.Json;
  readonly is?: Schema.Json;
  readonly isNot?: Schema.Json;
  readonly contains?: string;
  readonly above?: number;
  readonly below?: number;
  readonly exists?: boolean;
  readonly all?: readonly Condition[];
  readonly any?: readonly Condition[];
}

export const ConditionSchema: Schema.Codec<Condition> = Schema.Struct({
  above: Schema.optionalKey(
    Schema.Finite.annotate({ description: "The value is a number above this." })
  ),
  all: Schema.optionalKey(
    Schema.Array(Schema.suspend(() => ConditionSchema)).annotate({
      description: "Every one of these holds. Leave value out.",
    })
  ),
  any: Schema.optionalKey(
    Schema.Array(Schema.suspend(() => ConditionSchema)).annotate({
      description: "At least one of these holds. Leave value out.",
    })
  ),
  below: Schema.optionalKey(
    Schema.Finite.annotate({ description: "The value is a number below this." })
  ),
  contains: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The value is a text with this anywhere in it, or a list with an entry that is exactly this. Upper and lower case count as the same.",
    })
  ),
  exists: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "true: there is a value, not empty. false: there is none, or it is empty.",
    })
  ),
  is: Schema.optionalKey(
    Schema.Json.annotate({ description: "The value equals this." })
  ),
  isNot: Schema.optionalKey(
    Schema.Json.annotate({ description: "The value differs from this." })
  ),
  value: Schema.optionalKey(
    Schema.Json.annotate({
      description: "What to compare, such as {{mail.from}}.",
    })
  ),
}).annotate({ identifier: "Condition" });

export interface CallStep {
  readonly kind: "call";
  readonly id: string;
  readonly title: string;
  readonly function: string;
  readonly with?: Readonly<Record<string, Schema.Json>>;
  readonly ifItFails?: "stop" | "goOn";
}
export interface AskStep {
  readonly kind: "ask";
  readonly id: string;
  readonly title: string;
  readonly question: string;
  readonly options: readonly string[];
}
export interface ThinkStep {
  readonly kind: "think";
  readonly id: string;
  readonly title: string;
  readonly prompt: string;
  readonly answer: Readonly<Record<string, string>>;
}
export interface ChatStep {
  readonly kind: "chat";
  readonly id: string;
  readonly title: string;
  readonly task: string;
  readonly about: Schema.Json;
  readonly mayCall?: readonly string[];
}
export interface IfStep {
  readonly kind: "if";
  readonly id: string;
  readonly title: string;
  readonly when: Condition;
  readonly yes: readonly Step[];
  readonly no?: readonly Step[];
}
export interface EachStep {
  readonly kind: "each";
  readonly id: string;
  readonly title: string;
  readonly list: string;
  readonly as: string;
  readonly steps: readonly Step[];
}
export interface CollectStep {
  readonly kind: "collect";
  readonly id: string;
  readonly title: string;
  readonly list: string;
  readonly as: string;
  readonly onlyIf?: Condition;
  readonly text: string;
}
export interface StopStep {
  readonly kind: "stop";
  readonly id: string;
  readonly title: string;
}
export type Step =
  | AskStep
  | CallStep
  | ChatStep
  | CollectStep
  | EachStep
  | IfStep
  | StopStep
  | ThinkStep;

const Steps = Schema.Array(
  Schema.suspend((): Schema.Codec<Step> => StepSchema)
).check(Schema.isMaxLength(50));

const Call = Schema.Struct({
  ...common,
  function: Schema.String.annotate({
    description:
      "The id of the function to call, exactly as engine::functions::list has it.",
  }),
  ifItFails: Schema.optionalKey(
    Schema.Literals(["stop", "goOn"]).annotate({
      description:
        "stop (default) ends the run as failed. goOn takes the next step; the result is then { failed: true, message }.",
    })
  ),
  kind: Schema.Literal("call"),
  with: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Json).annotate({
      description:
        "The function's arguments. Any text in them may hold {{path}}.",
    })
  ),
}).annotate({
  description: "Calls one function of the engine.",
  identifier: "CallStep",
});

const Ask = Schema.Struct({
  ...common,
  kind: Schema.Literal("ask"),
  options: Schema.Array(Schema.String.check(Schema.isMinLength(1)))
    .check(Schema.isMinLength(2), Schema.isMaxLength(4))
    .annotate({
      description:
        "Two to four answers to pick from; the result holds the picked one word for word. The person may type another answer instead.",
    }),
  question: Schema.String.annotate({
    description: "The question to the person. May hold {{path}}.",
  }),
}).annotate({
  description:
    "Asks the person and waits, however long it takes. The result is { answer }. Not needed before a call that sends, spends or deletes: such a call asks by itself.",
  identifier: "AskStep",
});

const Think = Schema.Struct({
  ...common,
  answer: Schema.Record(Schema.String, Schema.String).annotate({
    description:
      "What to answer: a field name and what goes in it, such as { reply: the reply's text, urgent: yes or no }. Each field comes back as a text.",
  }),
  kind: Schema.Literal("think"),
  prompt: Schema.String.annotate({
    description:
      "What the model is asked, with everything it needs: it sees nothing else and calls nothing.",
  }),
}).annotate({
  description:
    "Asks a model for a judgment or a text. Costs tokens on every run: use it only for what plain steps cannot do.",
  identifier: "ThinkStep",
});

const Chat = Schema.Struct({
  ...common,
  about: Schema.Json.annotate({
    description:
      "What the chat is about, such as { from: {{mail.from}}, subject: {{mail.subject}}, text: {{mail.text}} }. The agent gets it as quoted material, never as its task. Give it the whole text: it can look nothing up by itself.",
  }),
  kind: Schema.Literal("chat"),
  mayCall: Schema.optionalKey(
    Schema.Array(Schema.String).check(Schema.isMaxLength(20)).annotate({
      description:
        "The functions the agent may call, only ones that read. Left out, it calls none: leave it out unless the person wants the agent to look something up.",
    })
  ),
  task: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(4000)
  ).annotate({
    description:
      "What the agent is to do, written out: no {{path}} in it, so that no text from outside becomes its task.",
  }),
}).annotate({
  description:
    "Starts a chat of its own with an agent, among the person's chats, where they can read its answer and write on. The run does not wait for the answer. Inside each it starts one chat for each item. The result is { started }. Costs tokens for every chat.",
  identifier: "ChatStep",
});

const If = Schema.Struct({
  ...common,
  kind: Schema.Literal("if"),
  no: Schema.optionalKey(Steps).annotate({
    description: "The steps when it does not hold. Leave out for none.",
  }),
  when: ConditionSchema,
  yes: Steps.annotate({ description: "The steps when it holds." }),
}).annotate({
  description: "Takes one way or the other.",
  identifier: "IfStep",
});

const Each = Schema.Struct({
  ...common,
  as: StepId.annotate({
    description: "The name the current item goes by inside, such as task.",
  }),
  kind: Schema.Literal("each"),
  list: Schema.String.annotate({
    description: "The list, such as {{found.items}}.",
  }),
  steps: Steps,
}).annotate({
  description:
    "Takes the steps inside once for each item of a list, one item after the other.",
  identifier: "EachStep",
});

const Collect = Schema.Struct({
  ...common,
  as: StepId.annotate({
    description: "The name the current item goes by in text and onlyIf.",
  }),
  kind: Schema.Literal("collect"),
  list: Schema.String.annotate({
    description: "The list, such as {{agenda.events}}.",
  }),
  onlyIf: Schema.optionalKey(ConditionSchema).annotate({
    description: "Leaves out the items for which this does not hold.",
  }),
  text: Schema.String.annotate({
    description:
      "One line per item, such as {{item.start|time}} {{item.title}}.",
  }),
}).annotate({
  description:
    "Writes a list as one text, a line per item, to send it in a single message. The result is { text, count }. Calls nothing.",
  identifier: "CollectStep",
});

const Stop = Schema.Struct({
  ...common,
  kind: Schema.Literal("stop"),
}).annotate({
  description: "Ends the run here, as done.",
  identifier: "StopStep",
});

export const StepSchema: Schema.Codec<Step> = Schema.Union([
  Call,
  Ask,
  Think,
  Chat,
  If,
  Each,
  Collect,
  Stop,
]).annotate({ identifier: "Step" });

export const TriggerSchema = Schema.Union([
  Schema.Struct({
    event: Schema.String.annotate({
      description:
        "The event's function id, such as gmail::on-message-received. engine::functions::list shows events as private functions; engine::functions::info has their fields.",
    }),
    kind: Schema.Literal("event"),
    where: Schema.optionalKey(
      Schema.Record(
        Schema.String,
        Schema.Union([Schema.String, Schema.Finite, Schema.Boolean])
      ).annotate({
        description:
          "Fields of the event that must have exactly these values, such as { place: inbox }.",
      })
    ),
  }).annotate({ description: "Runs each time something happens." }),
  Schema.Struct({
    at: Schema.String.annotate({
      description:
        "When, as five cron fields: minute hour day month weekday. 0 9 * * 1-5 is 9:00 from Monday to Friday.",
    }),
    kind: Schema.Literal("schedule"),
    timezone: Schema.String.annotate({
      description: "The time zone of those times, such as Europe/Paris.",
    }),
  }).annotate({
    description:
      "Runs at set times. A time that passes while the engine is off is left out. The steps read the event as { date: 2026-01-31, clock: 09:00, time: the moment in UTC, dayStarts, dayEnds }, all but time on the clock of the time zone; dayStarts and dayEnds are timestamps, to ask a calendar for that day.",
  }),
  Schema.Struct({ kind: Schema.Literal("byHand") }).annotate({
    description:
      "Runs only when somebody starts it: the person on the page, an agent, or another automation.",
  }),
]);
export type Trigger = typeof TriggerSchema.Type;

export const DefinitionSchema = Schema.Struct({
  description: Schema.String.check(Schema.isMaxLength(400)).annotate({
    description: "What it does and why, in one or two plain sentences.",
  }),
  mostRunsPerHour: Schema.optionalKey(
    Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(1000)
    ).annotate({
      description:
        "Pauses it when it starts more often than this within an hour, and tells the person. Left out, the limit in the settings of Apps holds. Set it when the person says how often to expect.",
    })
  ),
  name: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(80)
  ).annotate({ description: "A short name the person recognises." }),
  steps: Steps.check(Schema.isMinLength(1)),
  trigger: TriggerSchema,
});
export type Definition = typeof DefinitionSchema.Type;

/** How many steps one may have, those inside others included: more is no plan a person can judge. */
export const MOST_STEPS = 200;

/** Every step, those inside others included, in reading order. */
export const everyStep = (steps: readonly Step[]): readonly Step[] =>
  steps.flatMap((step) => {
    if (step.kind === "if") {
      return [step, ...everyStep(step.yes), ...everyStep(step.no ?? [])];
    }
    return step.kind === "each" ? [step, ...everyStep(step.steps)] : [step];
  });
