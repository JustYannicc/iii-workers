import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

import { Mode, RuleSettings } from "./balance-settings.ts";
import { DestinationNotAllowed } from "./destination-error.ts";
import { UnknownInstance } from "./failures.ts";

const Instant = Schema.String.annotate({
  description: "An instant, ISO 8601 in UTC",
});

const Which = Schema.optionalKey(
  Schema.String.annotate({
    description:
      "The instance's name from the gateway's settings. Omit it for the first instance.",
  })
);

export class BalanceFailed extends Schema.TaggedError<BalanceFailed>()(
  "BalanceFailed",
  {
    instance: Schema.String,
    reason: Schema.String,
    status: Schema.optionalKey(Schema.Int),
    step: Schema.String,
  }
) {
  override get message() {
    const status = this.status === undefined ? "" : ` (HTTP ${this.status})`;
    return `balancing ${this.instance} failed at ${this.step}: ${this.reason}${status}`;
  }
}

// What the rule reads of an account: the fields of gateway::accounts::list it needs.
const RuleWindow = Schema.Struct({
  leftPercent: Schema.optionalKey(Schema.Finite),
  name: Schema.String,
  resetsAt: Schema.optionalKey(Instant),
  status: Schema.optionalKey(Schema.String),
  usedPercent: Schema.optionalKey(Schema.Finite),
  windowMinutes: Schema.optionalKey(Schema.Int),
});

export const RuleAccount = Schema.Struct({
  available: Schema.Boolean,
  cooldowns: Schema.Array(
    Schema.Struct({ retryAt: Instant, scope: Schema.String })
  ),
  enabled: Schema.Boolean,
  index: Schema.String,
  kind: Schema.String,
  label: Schema.String,
  limits: Schema.Struct({
    observedAt: Schema.optionalKey(Instant),
    status: Schema.optionalKey(Schema.String),
    windows: Schema.Array(RuleWindow),
  }),
  plan: Schema.optionalKey(Schema.String),
});
export type RuleAccountFacts = typeof RuleAccount.Type;

export const Reason = Schema.Literals([
  "reading",
  "even",
  "no-reading",
  "pinned",
  "skipped",
  "off",
  "unavailable",
  "cooling",
  "used-up",
  "refused",
  "reserve",
]).annotate({
  description:
    "Why the account has its share: reading (left ÷ time to reset), even (another account has no valid reading), no-reading (an even or average share until it answers), pinned, or why it has none: skipped, off, unavailable, cooling, used-up, refused, reserve",
});
export type ShareReason = typeof Reason.Type;

export const ShareAccount = Schema.Struct({
  index: Schema.String,
  label: Schema.String,
  left: Schema.optionalKey(
    Schema.Finite.annotate({
      description: "What is left of the window the rule read, 0..1",
    })
  ),
  reason: Reason,
  resetsAt: Schema.optionalKey(Instant),
  share: Schema.Finite.annotate({
    description: "Its share of the vendor's new conversations, 0..1",
  }),
  until: Schema.optionalKey(
    Instant.annotate({ description: "When an account without a share is back" })
  ),
  usable: Schema.Boolean,
  weight: Schema.Int.annotate({
    description:
      "The share as a whole number out of 100, at least 1 for a usable account",
  }),
  why: Schema.String.annotate({ description: "The reason in plain words" }),
});
export type AccountShare = typeof ShareAccount.Type;

export const VendorShares = Schema.Struct({
  accounts: Schema.Array(ShareAccount),
  even: Schema.Boolean.annotate({
    description: "Shared evenly because some account has no valid reading",
  }),
  kind: Schema.String,
});
export type SharesOfVendor = typeof VendorShares.Type;

export const balanceShares = defineFunction({
  description:
    "The balancing rule, pure: per vendor, each account's share of new conversations is what is left of its longest window divided by the time until that window resets, normalised over the vendor's accounts. Accounts that are used up, refused, cooling down, off or unavailable get none. Accounts, readings, a time and the rule's settings in; a share, a weight out of 100 and a reason per account out. Writes nothing.",
  id: "gateway::balance::shares",
  input: Schema.Struct({
    accounts: Schema.Array(RuleAccount),
    now: Instant,
    settings: RuleSettings,
  }),
  output: Schema.Struct({ vendors: Schema.Array(VendorShares) }),
  readOnly: true,
});

export const VendorResult = Schema.Struct({
  accounts: Schema.Array(
    Schema.Struct({
      ...ShareAccount.fields,
      proxyWeight: Schema.optionalKey(
        Schema.Int.annotate({
          description:
            "The weight read from the proxy's accounts. If absent, the proxy uses its default of 1.",
        })
      ),
    })
  ),
  even: Schema.Boolean,
  kind: Schema.String,
  mode: Mode,
  trigger: Schema.Array(Schema.String).annotate({
    description:
      "What made it run: turn, account-change, reset, stale, settings, start or manual",
  }),
  workedOutAt: Instant,
});
export type VendorOutcome = typeof VendorResult.Type;

const DisplayedVendorResult = VendorResult.mapFields((fields) => ({
  ...fields,
  accounts: Schema.Array(
    fields.accounts.value.mapFields((account) => ({
      ...account,
      email: Schema.optionalKey(
        Schema.String.annotate({
          description:
            "The account email, returned only to the gateway worker and its console page.",
        })
      ),
    }))
  ),
}));

const Applying = Schema.Struct({
  notes: Schema.Array(Schema.String).annotate({
    description:
      "What was changed outside the gateway and so left as it is, in plain words",
  }),
  providers: Schema.Array(Schema.String).annotate({
    description:
      "The providers whose shares are written to the proxy; empty when none is",
  }),
  unfinished: Schema.Boolean.annotate({
    description:
      "Putting back was cut short and goes on with the next run; until then the proxy may still have some of the shares",
  }),
});

const Applied = Schema.Literals(["claude", "codex"]);

export const balanceApply = defineFunction({
  callers: "app",
  description:
    "Writes a provider's shares to the proxy from now on and makes conversations stay on their account, or stops that. Stopping the last one puts back what the gateway changed. Only the Models page can call it.",
  error: Schema.Union([UnknownInstance, BalanceFailed, DestinationNotAllowed]),
  id: "gateway::balance::apply",
  input: Schema.Struct({
    inUse: Schema.Array(Applied).annotate({
      description:
        "The providers whose shares the person saw in use. Nothing is changed when others are by now.",
    }),
    instance: Which,
    on: Schema.Boolean,
    provider: Applied,
  }),
  // The operator's own proxy; taken back whole by the same function.
  onBehalf: "nobody_else",
  output: Applying,
});

export const balanceExplain = defineFunction({
  callerBound: {
    no: "Only the gateway's own page sees the accounts' emails; everyone else gets the same answer without them.",
  },
  description:
    "Shows each vendor's latest proposed shares, the weights read from the proxy and whether the shares are written to it. Includes each account's reason, the trigger and the calculation time.",
  error: Schema.Union([UnknownInstance, BalanceFailed]),
  id: "gateway::balance::explain",
  input: Schema.Struct({ instance: Which }),
  output: Schema.Struct({
    applying: Schema.optionalKey(Applying),
    instance: Schema.String,
    issue: Schema.optionalKey(Schema.String),
    vendors: Schema.Array(DisplayedVendorResult),
  }),
  readOnly: true,
});

export const Trigger = Schema.Literals([
  "turn",
  "account-change",
  "reset",
  "stale",
  "settings",
  "start",
  "manual",
]);
export type TriggerKind = typeof Trigger.Type;

export const balanceRun = defineFunction({
  description:
    "Works out proposed shares from the proxy's accounts and saves them for display. The gateway's own triggers call it. It writes to the proxy only what a person switched on with gateway::balance::apply.",
  error: Schema.Union([UnknownInstance, BalanceFailed, DestinationNotAllowed]),
  id: "gateway::balance::run",
  input: Schema.Struct({
    instance: Which,
    trigger: Schema.Array(Trigger),
  }),
  internal: true,
  // The worker's own result, and the weights a person switched on; costs nothing.
  onBehalf: "nobody_else",
  output: Schema.Struct({
    instance: Schema.String,
    issue: Schema.optionalKey(Schema.String),
    nextAt: Schema.optionalKey(
      Instant.annotate({
        description:
          "When to run again: the earliest future reset, cooldown end or held write",
      })
    ),
    vendors: Schema.Array(
      Schema.Struct({
        kind: Schema.String,
        mode: Mode,
      })
    ),
  }),
});
