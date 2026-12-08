/* oxlint-disable max-classes-per-file -- the five ways a read fails, a few lines each. */
// What the worker offers: four reads of a CLIProxyAPI instance's management API. A worker that
// calls them imports this file (`import { accountsList } from "signalbox-gateway/contracts"`).
import { Schema } from "effect";
import { defineFunction } from "iii-effect";

export { Turn, turn } from "./turn-contract.ts";

// Failures. Each names the instance by its name from the settings, never by address or key.

export class UnknownInstance extends Schema.TaggedError<UnknownInstance>()(
  "UnknownInstance",
  { instance: Schema.String, known: Schema.Array(Schema.String) }
) {
  override get message() {
    return this.known.length === 0
      ? "No instance is configured: add one to the gateway's instances setting"
      : `No instance named ${JSON.stringify(this.instance)}; configured: ${this.known.join(", ")}`;
  }
}

export class KeyUnavailable extends Schema.TaggedError<KeyUnavailable>()(
  "KeyUnavailable",
  { code: Schema.String, instance: Schema.String }
) {
  override get message() {
    return `The management key of ${this.instance} did not resolve (${this.code})`;
  }
}

export class ManagementRefused extends Schema.TaggedError<ManagementRefused>()(
  "ManagementRefused",
  {
    instance: Schema.String,
    reason: Schema.String,
    remembered: Schema.Boolean.annotate({
      description:
        "true: this key was refused before and nothing was sent this time, because CLIProxyAPI bans an address after 5 refused keys",
    }),
    status: Schema.Int,
  }
) {
  override get message() {
    return this.status === 401
      ? `${this.instance} refused the management key: ${this.reason}`
      : `${this.instance} refused management access (${this.status}): ${this.reason}`;
  }
}

export class InstanceUnreachable extends Schema.TaggedError<InstanceUnreachable>()(
  "InstanceUnreachable",
  { instance: Schema.String, reason: Schema.String }
) {
  override get message() {
    return `${this.instance} could not be reached: ${this.reason}`;
  }
}

export class UnexpectedAnswer extends Schema.TaggedError<UnexpectedAnswer>()(
  "UnexpectedAnswer",
  {
    instance: Schema.String,
    path: Schema.String,
    reason: Schema.String,
    status: Schema.Int,
  }
) {
  override get message() {
    return `${this.instance} answered ${this.path} with ${this.status}: ${this.reason}`;
  }
}

/** Everything a read of an instance can fail with. */
export const ReadFailure = Schema.Union([
  UnknownInstance,
  KeyUnavailable,
  ManagementRefused,
  InstanceUnreachable,
  UnexpectedAnswer,
]);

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
      "The name from the instance's labels setting, else <kind>-<first 6 of index>. Never an email address.",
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

export const accountsList = defineFunction({
  description:
    "Lists the accounts of a CLIProxyAPI instance with what the proxy knows of each: vendor, plan, state, cooldowns, the last error, and the vendor's limit figures with their reset times. Reads only; no token or email address is returned.",
  error: ReadFailure,
  id: "gateway::accounts::list",
  input: Which,
  output: Schema.Struct({
    accounts: Schema.Array(Account),
    instance: Schema.String,
    observedAt: Instant,
  }),
});

export const modelsList = defineFunction({
  description:
    "Lists the models a CLIProxyAPI instance serves, each with the vendors and the number of accounts that serve it. Reads only.",
  error: ReadFailure,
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
  id: "gateway::usage::read",
  input: Which,
  output: Schema.Struct({
    accounts: Schema.Array(AccountUsage),
    byKind: Schema.Record(Schema.String, KindCount),
    instance: Schema.String,
    observedAt: Instant,
  }),
});
