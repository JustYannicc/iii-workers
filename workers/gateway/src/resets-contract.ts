// The limit resets a vendor has given an account, and using one. Using one cannot be undone, so
// both functions answer the gateway's own page alone, where a person presses the button.
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

import { ReadFailure } from "./failures.ts";
import { Instant, Limits } from "./limits-contract.ts";

const Instance = Schema.optionalKey(
  Schema.String.annotate({
    description:
      "The instance's name from the settings. Omit it for the first instance.",
  })
);

const Provider = Schema.Literals(["claude", "codex"]);

const ResetLine = Schema.Struct({
  batches: Schema.Array(
    Schema.Struct({ left: Schema.Int, until: Schema.optionalKey(Instant) })
  ).annotate({
    description:
      "How many end when, the soonest first. No until: the vendor gave no end.",
  }),
  blocked: Schema.optionalKey(
    Schema.Literals([
      "paused",
      "not_started",
      "cooldown",
      "needs_limit",
      "not_now",
    ]).annotate({ description: "Why these cannot be used now" })
  ),
  from: Schema.optionalKey(
    Instant.annotate({ description: "When they can be used, if it was said" })
  ),
  left: Schema.Int,
  offer: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "What gateway::resets::use takes to use the one that ends first. It stops working once anything about the offer changes.",
    })
  ),
  refills: Schema.Literals([
    "five_hour",
    "week",
    "both",
    "fable",
    "not_stated",
  ]).annotate({
    description: "The limits it refills. not_stated: the vendor does not say.",
  }),
  says: Schema.optionalKey(
    Schema.String.annotate({ description: "The vendor's own words for it" })
  ),
});

const Holder = Schema.Struct({
  email: Schema.optionalKey(Schema.String),
  label: Schema.String.annotate({
    description:
      "The label from the instance settings, or <kind>-<first 6 of index>.",
  }),
  organization: Schema.optionalKey(
    Schema.String.annotate({
      description: "The organization's name, when Claude says it",
    })
  ),
  plan: Schema.optionalKey(Schema.String),
});

const ResetAccount = Schema.Union([
  Schema.Struct({
    account: Schema.String.annotate({
      description: "A fingerprint of the vendor's account behind this index",
    }),
    holder: Schema.optionalKey(
      Holder.annotate({
        description:
          "Whose account the resets are, from the same read, for the question's words. Only when one account was asked for.",
      })
    ),
    index: Schema.String,
    limits: Schema.optionalKey(
      Limits.annotate({
        description:
          "The limits as the vendor states them now. Absent: not asked for, or unknown.",
      })
    ),
    provider: Provider,
    resets: Schema.Array(ResetLine),
    state: Schema.Literal("read"),
    unanswered: Schema.optionalKey(
      Schema.Struct({ at: Instant, heldUntil: Schema.optionalKey(Instant) })
    ).annotate({
      description:
        "A reset was sent at this time and no answer came. Until heldUntil nothing can be used.",
    }),
    unreadable: Schema.optionalKey(
      Schema.Int.annotate({ description: "Resets that could not be read" })
    ),
  }),
  Schema.Struct({
    index: Schema.String,
    provider: Provider,
    reason: Schema.Literals([
      "turned_off",
      "no_account_id",
      "no_organization",
      "signed_out",
      "not_allowed",
      "rate_limited",
      "provider_error",
      "no_answer",
      "not_in_answer",
      "unreadable",
      "no_record",
    ]),
    state: Schema.Literal("unknown"),
  }),
]);

export const resetsList = defineFunction({
  callers: "app",
  description:
    "Asks Claude and Codex which limit resets each account has: how many, until when and what each refills. Sends one or two requests per account to the vendor and uses nothing.",
  error: ReadFailure,
  id: "gateway::resets::list",
  // Its answer can hold an address and an organization's name: no other worker may observe it.
  observable: false,
  input: Schema.Struct({
    index: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Only this account, with its limits: what the page reads before it asks the person",
      })
    ),
    instance: Instance,
  }),
  output: Schema.Struct({
    accounts: Schema.Array(ResetAccount),
    instance: Schema.String,
    readAt: Instant,
  }),
  readOnly: true,
  visibility: ["app"],
});

/** Nothing was sent to the vendor. */
export class ResetRefused extends Schema.TaggedError<ResetRefused>()(
  "ResetRefused",
  {
    reason: Schema.Literals([
      "account_changed",
      "account_gone",
      "account_unreadable",
      "busy",
      "changed",
      "no_record",
    ]),
  }
) {
  override get message() {
    return `No reset was used (${this.reason})`;
  }
}

export const ResetOutcome = Schema.Literals([
  "reset",
  "already_used",
  "not_needed",
  "not_offered",
  "cooldown",
  "signed_out",
  "not_allowed",
  "rate_limited",
  "not_sent",
  "no_answer",
]).annotate({
  description:
    "no_answer: it was sent and nobody knows whether it was used. It is never sent again by itself.",
});

export const resetUse = defineFunction({
  callers: "app",
  description:
    "Uses one limit reset of an account, for a person who pressed the button on the Models page. It cannot be undone and is sent to the vendor at most once.",
  error: Schema.Union([...ReadFailure.members, ResetRefused]),
  id: "gateway::resets::use",
  input: Schema.Struct({
    account: Schema.String,
    index: Schema.String,
    instance: Instance,
    offer: Schema.String,
  }),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    earlier: Schema.optionalKey(
      Instant.annotate({
        description:
          "This press used nothing, but an earlier use sent at this time got no answer and may have been used.",
      })
    ),
    limits: Schema.optionalKey(
      Limits.annotate({ description: "The limits, read after the reset" })
    ),
    outcome: ResetOutcome,
    provider: Provider,
    warning: Schema.optionalKey(Schema.Literal("cooldown_not_cleared")),
  }),
  visibility: ["app"],
});

const SentReset = Schema.Struct({
  at: Instant,
  label: Schema.String.annotate({ description: "The account's label" }),
  left: Schema.Int.annotate({
    description: "How many saved resets the account has after it",
  }),
  outcome: ResetOutcome,
});

export const resetUseWhenEmpty = defineFunction({
  callers: "any",
  description:
    "Uses one saved Claude limit reset, if there is need: only for an account whose week is used up and renews in more than 12 hours, one a day for each, and only while no other Claude account has room or before the reset ends within a day. It works only where the person allowed it on the Models page, decides everything itself and says what it did, or why nothing. A used reset is gone.",
  error: Schema.Union([...ReadFailure.members, ResetRefused]),
  id: "gateway::resets::use-when-empty",
  input: Schema.Struct({ instance: Instance }),
  keeps:
    "A used reset cannot be taken back. It is used only where an account's week is used up, and refills that week, which is all it is for.",
  onBehalf: "nobody_else",
  output: Schema.Struct({
    instance: Schema.String,
    nothing: Schema.optionalKey(
      Schema.Literals([
        "switched_off",
        "looked_just_now",
        "one_on_its_way",
        "none_used_up",
        "renews_soon",
        "used_today",
        "no_reset",
        "others_have_room",
      ]).annotate({ description: "Why nothing was sent to Claude" })
    ),
    lately: Schema.optionalKey(
      SentReset.annotate({
        description:
          "With looked_just_now: the reset another call sent in these minutes. After outcome reset there is room again.",
      })
    ),
    used: Schema.optionalKey(
      SentReset.annotate({
        description: "The one reset it sent, and Claude's answer",
      })
    ),
  }),
});

export const resetsUsed = defineFunction({
  callers: "app",
  description:
    "The saved Claude limit resets that gateway::resets::use-when-empty has used, the latest first: when, for which account, how many it has left, and Claude's answer.",
  error: Schema.Union([...ReadFailure.members, ResetRefused]),
  id: "gateway::resets::used",
  input: Schema.Struct({ instance: Instance }),
  observable: false,
  output: Schema.Struct({
    instance: Schema.String,
    on: Schema.Boolean.annotate({
      description: "Whether the person allows it",
    }),
    uses: Schema.Array(SentReset),
  }),
  readOnly: true,
  visibility: ["app"],
});

export const resetsAllow = defineFunction({
  callers: "app",
  description:
    "Lets the gateway use saved Claude limit resets by itself, or stops it, for a person who pressed the switch on the Models page. Uses none.",
  error: ResetRefused,
  id: "gateway::resets::allow",
  input: Schema.Struct({ on: Schema.Boolean }),
  observable: false,
  onBehalf: "nobody_else",
  output: Schema.Struct({
    on: Schema.Boolean,
    underway: Schema.optionalKey(
      Schema.Literal(true).annotate({
        description:
          "Switched off while a reset was already on its way: that one may still be used.",
      })
    ),
  }),
  visibility: ["app"],
});

export type AccountResets = typeof ResetAccount.Type;
export type ResetHolder = typeof Holder.Type;
export type Reset = typeof ResetLine.Type;
export type ResetResult = typeof resetUse.output.Type;
export type ResetProvider = typeof Provider.Type;
