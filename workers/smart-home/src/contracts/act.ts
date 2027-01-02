// Acting on the home: any action, scenes and automations. Every function here changes something,
// so each tells the rules it writes; actions that could do harm have a function of their own.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
  QuoteRefused,
} from "person-approval/contract";
import { asked, own, takesOnly } from "person-approval/line";

import {
  BackendFailed,
  NotFound,
  Refused,
  Sensitive,
  Unavailable,
} from "./errors.ts";
import { problems } from "./read.ts";
import {
  ActionId,
  BackendId,
  HomeId,
  NextCursor,
  optional,
  paging,
  State,
  Target,
} from "./shapes.ts";

const write = { facts: () => ({ effect: "write" as const }) };

const ActionInput = Schema.Struct({
  action: ActionId,
  data: optional(
    Schema.Record(Schema.String, Schema.Json),
    "What the action takes, as smart-home::actions::list names it, such as { brightness_pct: 40 }. What it acts on goes in target, never here."
  ),
  response: optional(
    Schema.Boolean,
    "Ask for the action's answer, for actions that give one (a search, a forecast)."
  ),
  backend: optional(
    BackendId,
    "Which backend runs an action with no target, when there is more than one."
  ),
  target: optional(
    Target,
    "What it acts on, by <backend>:<id>; some actions take none."
  ),
});

const ActionOutput = Schema.Struct({
  changed: Schema.Array(State).annotate({
    description: "The states of the targeted entities after the action.",
  }),
  response: Schema.NullOr(Schema.Json).annotate({
    description:
      "The action's answer, when response was asked for and it gives one.",
  }),
});

export const callAction = defineFunction({
  description:
    "Reads forecasts and calendars or runs an action on exempt entities when all other checks pass. Changes ask by default. On Sensitive, use smart-home::actions::ask with the same input and pass its quote and words to smart-home::actions::call-sensitive.",
  error: Schema.Union([
    Unavailable,
    NotFound,
    Refused,
    BackendFailed,
    Sensitive,
  ]),
  guard: write,
  id: "smart-home::actions::call",
  title: "Run a home action",
  input: takesOnly(ActionInput),
  // Only what the sensitive setting lets through runs here: the person's own everyday things
  // at home. Anything else fails Sensitive and goes through smart-home::actions::call-sensitive.
  onBehalf: "nobody_else",
  output: ActionOutput,
});

export const askAction = defineFunction({
  description:
    "Prepares one question for the whole action: everything it reaches in a room, a scene or a group, and any requested temperature change. Refused when too much has to be named: ask for fewer. Pass the quote and words unchanged to smart-home::actions::call-sensitive for approval. Nothing runs here.",
  error: Schema.Union([Unavailable, NotFound, Refused, BackendFailed]),
  guard: { facts: () => ({ effect: "read" as const }) },
  id: "smart-home::actions::ask",
  title: "Prepare a home action for approval",
  input: takesOnly(ActionInput),
  // Keeps a quote in the worker's own state and answers in words; it acts on nothing.
  onBehalf: "nobody_else",
  output: Schema.Struct({
    expires: Schema.String.annotate({
      description: "When the quote stops being usable (ISO 8601).",
    }),
    matched: Schema.Array(Schema.String).annotate({
      description:
        "What made it need a person, as the sensitive setting matched it.",
    }),
    quote: Schema.String,
    words: Schema.String.annotate({
      description:
        "What will happen, as the person reads it. Pass it unchanged to call-sensitive.",
    }),
  }),
});

/**
 * Acts on the person's home in their name (`onBehalf: "acts_physically"`: a lock, an oven, a
 * garage, the heating; a message to someone takes the same approval), so it runs only after the
 * person approves exactly this call in approval-gate (`person-approval`): keep it in the
 * deployment's `always_ask`.
 */
const CALL_SENSITIVE = "smart-home::actions::call-sensitive";

// The person reads the quote's own words (describeSensitiveLive), which the quote holds the call to. This
// line stands for them, so that a call with a field the function does not take is said to be refused.
export const quotedCall = asked(
  Schema.Struct({
    quote: Schema.String.annotate({
      description: "The quote from smart-home::actions::ask.",
    }),
    words: Schema.String.annotate({
      description:
        "The words smart-home::actions::ask answered, unchanged: what the person allows.",
    }),
  }),
  () => own("Run what was quoted")
);

export const callSensitive = defineFunction({
  approvalDescribe: describeId({ id: CALL_SENSITIVE }),
  description:
    "Runs what smart-home::actions::ask quoted, once, and only after a person allowed exactly this call (this quote and these words) in approval-gate. Anything else is refused with NeedsPersonApproval (a hold still waiting, a rule, full mode, another caller) or QuoteRefused (a quote unknown, used, expired, showing other words, or whose scene or group holds something else now: ask again).",
  error: Schema.Union([
    Unavailable,
    NotFound,
    Refused,
    BackendFailed,
    NeedsPersonApproval,
    QuoteRefused,
  ]),
  guard: write,
  id: CALL_SENSITIVE,
  title: "Run an approved home action",
  input: quotedCall.input,
  onBehalf: "acts_physically",
  output: ActionOutput,
});

/** What approval-gate shows the person deciding a held call-sensitive: its words. */
export const describeSensitive = describeContract({
  ...callSensitive,
  input: quotedCall.described,
});

const Scene = Schema.Struct({
  area: Schema.NullOr(Schema.String),
  entities: Schema.Array(HomeId).annotate({
    description: "What it sets, when the backend says.",
  }),
  entity: HomeId,
  lastActivated: Schema.NullOr(Schema.String),
  name: Schema.String,
});

export const listScenes = defineFunction({
  description:
    "Lists the scenes the home holds, such as Movie night or Leaving.",
  error: Unavailable,
  id: "smart-home::scenes::list",
  title: "List scenes",
  input: Schema.Struct({
    area: optional(HomeId, "Only this area."),
    ...paging,
  }),
  output: Schema.Struct({
    next_cursor: NextCursor,
    problems,
    scenes: Schema.Array(Scene),
  }),
  readOnly: true,
});

export const activateScene = defineFunction({
  description:
    "Activates a scene only if it and all its members are exempt and pass the other checks. On Sensitive, ask once for scene.turn_on with smart-home::actions::ask.",
  error: Schema.Union([
    Unavailable,
    NotFound,
    Refused,
    BackendFailed,
    Sensitive,
  ]),
  guard: write,
  id: "smart-home::scenes::activate",
  title: "Activate a scene",
  input: takesOnly(
    Schema.Struct({
      scene: HomeId.annotate({
        description: "The scene, such as scene.movie_night.",
      }),
      transition: optional(
        Schema.Finite,
        "Seconds to fade over, where lights allow it."
      ),
    })
  ),
  // Only what the sensitive setting lets through runs here: the person's own everyday things
  // at home. Anything else fails Sensitive and goes through smart-home::actions::call-sensitive.
  onBehalf: "nobody_else",
  output: Schema.Struct({ activated: HomeId }),
});

const Automation = Schema.Struct({
  description: Schema.NullOr(Schema.String),
  enabled: Schema.Boolean,
  entity: HomeId,
  kind: Schema.Literals(["automation", "script"]),
  lastTriggered: Schema.NullOr(Schema.String),
  name: Schema.String,
  running: Schema.Boolean,
});

export const listAutomations = defineFunction({
  description:
    "Lists the automations and scripts that live in the home's backend, whether each is on and when it last ran.",
  error: Unavailable,
  id: "smart-home::automations::list",
  title: "List automations and scripts",
  input: Schema.Struct({ ...paging }),
  output: Schema.Struct({
    automations: Schema.Array(Automation),
    problems,
    next_cursor: NextCursor,
  }),
  readOnly: true,
});

export const runAutomation = defineFunction({
  description:
    "Runs an automation now (only when its conditions hold, unless told to skip them) or a script. Requires both trust and an exception or returns Sensitive.",
  error: Schema.Union([
    Unavailable,
    NotFound,
    Refused,
    BackendFailed,
    Sensitive,
  ]),
  guard: write,
  id: "smart-home::automations::run",
  title: "Run an automation or script",
  input: takesOnly(
    Schema.Struct({
      automation: HomeId.annotate({
        description: "automation.… or script.…",
      }),
      skipConditions: optional(
        Schema.Boolean,
        "Run an automation even when its conditions do not hold; off unless given, since a condition may be its author's safety check."
      ),
      variables: optional(
        Schema.Record(Schema.String, Schema.Json),
        "Variables for a script."
      ),
    })
  ),
  // Only what the sensitive setting lets through runs here: the person's own everyday things
  // at home. Anything else fails Sensitive and goes through smart-home::actions::call-sensitive.
  onBehalf: "nobody_else",
  output: Schema.Struct({ ran: HomeId }),
});

export const enableAutomation = defineFunction({
  description:
    "Turns an automation on or off. Requires both trust and an exception or returns Sensitive.",
  error: Schema.Union([
    Unavailable,
    NotFound,
    Refused,
    BackendFailed,
    Sensitive,
  ]),
  guard: write,
  id: "smart-home::automations::enable",
  title: "Enable or disable an automation",
  input: takesOnly(
    Schema.Struct({
      automation: HomeId,
      enabled: Schema.Boolean,
    })
  ),
  // Only what the sensitive setting lets through runs here: the person's own everyday things
  // at home. Anything else fails Sensitive and goes through smart-home::actions::call-sensitive.
  onBehalf: "nobody_else",
  output: Schema.Struct({ automation: HomeId, enabled: Schema.Boolean }),
});
