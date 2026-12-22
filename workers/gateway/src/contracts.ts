// What the worker offers: reads of a CLIProxyAPI instance's management API, the accounts page's
// writes, the turns its front door records, and the balancer. A worker that calls them imports this file
// (`import { accountsList } from "gateway/contracts"`).
import * as Schema from "effect/Schema";
import { UsageView, UsageWindow } from "health-contract/usage";
import { CallFailed, defineFunction } from "iii-effect/contract";

import { ReadFailure } from "./failures.ts";
import {
  TeamNotConfigured,
  UnexpectedTeamAnswer,
} from "./team/panels-contract.ts";

export const teamUsage = defineFunction({
  callers: "app",
  description:
    "Read published pool tokens, tokens per person per day and available team totals for full local days.",
  error: Schema.Union([TeamNotConfigured, UnexpectedTeamAnswer, CallFailed]),
  id: "gateway::team::usage",
  input: UsageWindow,
  internal: true,
  output: UsageView,
  readOnly: true,
});

export { CapReadFailure, capsList } from "./cap-contract.ts";
export { DestinationNotAllowed } from "./destination-error.ts";

export {
  InstanceUnreachable,
  KeyUnavailable,
  ManagementRefused,
  ReadFailure,
  UnexpectedAnswer,
  UnknownInstance,
} from "./failures.ts";
export {
  HistoryReadFailure,
  historyStatus,
  historySync,
  usageAccounts,
  usageForecast,
  usageOverview,
  usageSeries,
} from "./history-contract.ts";
export { poolMode } from "./pool-contracts.ts";
export {
  TeamNotConfigured,
  teamClaudeWeeks,
  teamForecast,
  teamGauges,
  teamHealth,
  teamPlanningStatus,
  teamPool,
  teamTools,
  UnexpectedTeamAnswer,
} from "./team/panels-contract.ts";
export { Turn, turn } from "./turn-contract.ts";
export {
  CapacityReadFailure,
  capacityRunway,
  capacitySample,
} from "./capacity-contract.ts";
export {
  BalanceFailed,
  balanceExplain,
  balanceRun,
  balanceShares,
} from "./balance-contract.ts";
export {
  AccountNotFound,
  removeAccount,
  setEnabled,
  SignInRefused,
  signInCancel,
  signInFinish,
  signInStart,
  signInStatus,
} from "./accounts-contract.ts";

// Input and output.

const Which = Schema.Struct({
  instance: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The instance's name from the gateway's settings. Omit it for the first instance.",
    })
  ),
});

const Instant = Schema.String.annotate({
  description: "An instant, ISO 8601 in UTC",
});

const Window = Schema.Struct({
  leftPercent: Schema.optionalKey(Schema.Finite),
  limitReached: Schema.optionalKey(Schema.Boolean),
  name: Schema.String.annotate({
    description:
      "The window as the vendor names it: 5h and 7d (and per-model ones such as 7d_oi) for Claude, primary and secondary (and named additional limits) for Codex",
  }),
  resetsAt: Schema.optionalKey(Instant),
  status: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The vendor's word for it, such as allowed, allowed_warning or rejected",
    })
  ),
  usedPercent: Schema.optionalKey(Schema.Finite),
  windowMinutes: Schema.optionalKey(Schema.Int),
});

export const Limits = Schema.Struct({
  observedAt: Schema.optionalKey(
    Instant.annotate({
      description:
        "When the vendor's answer these figures come from arrived. Absent: the account has not answered since the proxy started.",
    })
  ),
  signals: Schema.Record(Schema.String, Schema.String).annotate({
    description:
      "The limit headers of that answer exactly as the proxy recorded them, for fields the windows do not interpret",
  }),
  status: Schema.optionalKey(Schema.String),
  windows: Schema.Array(Window),
});

const Cooldown = Schema.Struct({
  httpStatus: Schema.optionalKey(Schema.Int),
  model: Schema.optionalKey(Schema.String),
  reason: Schema.String.annotate({
    description:
      "credential_quota (the whole account is used up), quota (one model), or the proxy's reason for a pause",
  }),
  remainingSeconds: Schema.Int,
  retryAt: Instant,
  scope: Schema.String.annotate({ description: "credential or model" }),
});

export const Account = Schema.Struct({
  available: Schema.Boolean.annotate({
    description: "The proxy would send a request to it now",
  }),
  cooldowns: Schema.Array(Cooldown),
  email: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The account email, returned only to the gateway worker and its console page.",
    })
  ),
  enabled: Schema.Boolean,
  index: Schema.String.annotate({
    description:
      "The proxy's stable id for the account (a hash). Name it in the instance's labels setting.",
  }),
  kind: Schema.String.annotate({
    description: "The vendor: claude, codex, xai, …",
  }),
  label: Schema.String.annotate({
    description:
      "The label from the instance settings, or <kind>-<first 6 of index>.",
  }),
  lastError: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The vendor's last refusal, as type: message, email addresses removed",
    })
  ),
  lastRefreshAt: Schema.optionalKey(Instant),
  limits: Limits,
  modelLimits: Schema.Record(Schema.String, Limits).annotate({
    description:
      "Limits the vendor reported on answers for one model, by model",
  }),
  nextRetryAt: Schema.optionalKey(Instant),
  plan: Schema.optionalKey(Schema.String),
  priority: Schema.optionalKey(Schema.Int),
  status: Schema.String,
  subscriptionUntil: Schema.optionalKey(Instant),
  weight: Schema.optionalKey(Schema.Int),
});

const Bucket = Schema.Struct({
  failed: Schema.Int,
  start: Instant,
  succeeded: Schema.Int,
});

const AccountUsage = Schema.Struct({
  failed: Schema.Int,
  kind: Schema.String,
  label: Schema.String,
  recent: Schema.Array(Bucket).annotate({
    description:
      "Requests per 10 minutes, oldest first, the newest still running",
  }),
  succeeded: Schema.Int,
});

const KindCount = Schema.Struct({
  available: Schema.Int,
  failed: Schema.Int,
  succeeded: Schema.Int,
  total: Schema.Int,
});

// Functions.

export const status = defineFunction({
  description:
    "Reports a CLIProxyAPI instance: its version, whether usage statistics are on, its routing strategy, and its accounts counted by vendor. Reads only.",
  error: ReadFailure,
  readOnly: true,
  id: "gateway::status",
  input: Which,
  output: Schema.Struct({
    accounts: Schema.Record(Schema.String, KindCount),
    buildDate: Schema.optionalKey(Schema.String),
    commit: Schema.optionalKey(Schema.String),
    instance: Schema.String,
    routingStrategy: Schema.String,
    usageStatistics: Schema.Boolean,
    version: Schema.optionalKey(Schema.String),
  }),
});

export const PersonalSpeed = Schema.Struct({
  kind: Schema.String,
  multiple: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 10 })),
  window: Schema.Literals(["session", "weekly"]),
  percent: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
  expiresAt: Schema.Int,
  until: Schema.Int,
  emptyAt: Schema.optionalKey(Schema.Int),
});

export const accountsList = defineFunction({
  description:
    "Lists the accounts of a CLIProxyAPI instance with what the proxy knows of each: vendor, plan, state, cooldowns, the last error, and the vendor's limit figures with their reset times. Reads only.",
  error: ReadFailure,
  readOnly: true,
  id: "gateway::accounts::list",
  input: Which,
  output: Schema.Struct({
    accounts: Schema.Array(Account),
    weeklyReservePercent: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 90 }))
    ),
    speeds: Schema.optionalKey(Schema.Array(PersonalSpeed)),
    learningSpeed: Schema.optionalKey(Schema.Array(Schema.String)),
    instance: Schema.String,
    observedAt: Instant,
  }),
});

export const modelsList = defineFunction({
  description:
    "Lists the models a CLIProxyAPI instance serves, each with the vendors and the number of accounts that serve it. Reads only.",
  error: ReadFailure,
  readOnly: true,
  id: "gateway::models::list",
  input: Which,
  output: Schema.Struct({
    instance: Schema.String,
    models: Schema.Array(
      Schema.Struct({
        accounts: Schema.Int,
        displayName: Schema.optionalKey(Schema.String),
        id: Schema.String,
        kinds: Schema.Array(Schema.String),
        ownedBy: Schema.optionalKey(Schema.String),
      })
    ),
  }),
});

export const usageRead = defineFunction({
  description:
    "Reads the requests a CLIProxyAPI instance has counted per account since it last started: succeeded and failed in total, and per 10 minutes for the last 200 minutes. Reads only; leaves the proxy's usage queue alone.",
  error: ReadFailure,
  readOnly: true,
  id: "gateway::usage::read",
  input: Which,
  output: Schema.Struct({
    accounts: Schema.Array(AccountUsage),
    byKind: Schema.Record(Schema.String, KindCount),
    instance: Schema.String,
    observedAt: Instant,
  }),
});
