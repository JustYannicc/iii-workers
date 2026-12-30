// What the gateway tells iii's Usage page: per UTC day, provider and model, what went through the
// proxy, whoever asked. The form is the page's (iii-hq/workers, usage/README.md): it refuses an
// answer with any other field, so no account, hour or id can be added here without it noticing.
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

import { DestinationNotAllowed } from "../destination-error.ts";
import { HistoryReadFailure } from "../history-contract.ts";

const Day = Schema.String.annotate({
  description: "A day in UTC (YYYY-MM-DD)",
});
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const Cover = Schema.Struct({
  provider: Schema.String.annotate({
    title: "Provider",
    description:
      "The provider's name in the usage history, such as claude or codex.",
  }).check(
    Schema.isPattern(/^[\w.-]{1,200}$/u, {
      expected: "letters, digits, dots, hyphens and underscores",
    })
  ),
  agents: Schema.Array(Schema.NonEmptyString).annotate({
    title: "Agents",
    description:
      "Every agent of iii with at least one turn through this proxy, by the name iii's Usage page shows.",
  }),
  whole: Schema.Boolean.annotate({
    title: "All their turns",
    description:
      "Turn this on only if none of these agents ever reaches the provider another way.",
  }),
});

const ModelUsage = Schema.Struct({
  provider: Schema.String,
  model: Schema.String,
  requests: Count,
  failed: Count,
  unpriced: Count.annotate({
    description: "Requests whose cost nobody knows",
  }),
  input: Count.annotate({ description: "Input tokens without the cache" }),
  cache_read: Count,
  cache_write: Count,
  output: Count,
  cost_usd: Schema.optionalKey(
    Schema.Finite.annotate({
      description:
        "At the provider's list prices. Left out when no request has a price.",
    })
  ),
});

export const usageSource = defineFunction({
  id: "gateway::usage::source",
  title: "Usage through the proxy",
  description:
    "What went through the proxy per UTC day, provider and model, from the retained usage history. Both days are included, at most 366. Says how much somebody used in all their tools, so agents may not call it.",
  input: Schema.Struct({ from: Day, to: Day }),
  output: Schema.Struct({
    title: Schema.String,
    until_ms: Count.annotate({
      description: "Up to when the history is complete, 0 when there is none",
    }),
    covers: Schema.Array(Cover),
    days: Schema.Array(
      Schema.Struct({
        day: Day,
        complete: Schema.Boolean,
        models: Schema.Array(ModelUsage),
      })
    ),
  }),
  error: Schema.Union([HistoryReadFailure, DestinationNotAllowed]),
  observable: false,
  readOnly: true,
});
export type UsageSource = typeof usageSource.output.Type;
