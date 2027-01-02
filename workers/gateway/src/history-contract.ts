import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

import { DestinationNotAllowed } from "./destination-error.ts";
import { Capacity, Forecasts } from "./usage/forecast-contract.ts";
import { TimeZone } from "./usage/time-zone.ts";

export type {
  CapacityForecast,
  PoolCapacityHistory,
  UsageForecast,
  UsageForecasts,
  UsageHistoryGap,
  UsageMiss,
  UsageProjection,
} from "./usage/forecast-contract.ts";

const Instant = Schema.String.annotate({
  description: "An ISO 8601 timestamp with an offset",
});
const Day = Schema.String.annotate({
  description: "Calendar date (YYYY-MM-DD) in the configured time zone",
});
const Timestamp = Schema.NullOr(Instant);
const Provider = Schema.NullOr(Schema.String);
const Count = Schema.Int;
const Range = Schema.Struct({
  from: Instant,
  to: Instant,
  instance: Schema.optionalKey(Schema.String),
});
const Span = Schema.Struct({ from: Instant, to: Instant });
export class HistoryReadFailure extends Schema.TaggedError<HistoryReadFailure>()(
  "HistoryReadFailure",
  { message: Schema.String }
) {}

const TokenSum = Schema.Struct({
  sum: Schema.NullOr(Schema.String),
  known: Count,
  missing: Count,
});
const Tokens = Schema.Struct({
  input: TokenSum,
  output: TokenSum,
  cacheRead: TokenSum,
  cacheWrite: TokenSum,
  reasoning: TokenSum,
  total: TokenSum,
});
const Estimate = Schema.Struct({
  status: Schema.Literals(["available", "unavailable"]),
  amount: Schema.NullOr(Schema.String),
  currency: Schema.Literal("USD"),
  pricedRequests: Count,
  reason: Schema.optionalKey(Schema.String),
  excluded: Schema.Struct({
    unknownKind: Count,
    unknownKindValue: Schema.NullOr(Schema.String),
    unpriced: Count,
  }),
  price: Schema.Null,
});
const Bucket = Schema.Struct({
  at: Instant,
  end: Instant,
  partial: Schema.Boolean,
  requests: Count,
  failed: Count,
  limited: Count,
  refusedBeforeLab: Schema.optionalKey(Count),
  details: Schema.NullOr(
    Schema.Struct({ tokens: Tokens, apiEstimate: Estimate })
  ),
});
const Group = Schema.Struct({
  provider: Provider,
  model: Schema.optionalKey(Provider),
  countsOnly: Schema.Boolean,
  buckets: Schema.Array(Bucket),
});
const Source = Schema.Struct({
  source: Schema.String,
  kind: Schema.Literals(["gateway", "import"]),
  firstAt: Timestamp,
  lastAt: Timestamp,
  completion: Schema.optionalKey(
    Schema.Struct({
      frozenFrom: Instant,
      frozenTo: Instant,
      verifiedRows: Schema.String,
    })
  ),
});
const Heatmap = Schema.Struct({
  from: Instant,
  to: Instant,
  basis: Schema.Literal("recorded-usage"),
  status: Schema.Literals(["available", "unavailable"]),
  reason: Schema.optionalKey(Schema.String),
  cells: Schema.Array(
    Schema.Struct({
      provider: Provider,
      weekday: Count,
      hour: Count,
      requests: Count,
      tokens: TokenSum,
      sampleHours: Count,
    })
  ),
});
const Incidents = Schema.Struct({
  from: Instant,
  to: Instant,
  status: Schema.Literals(["available", "partial", "unavailable"]),
  requests: Count,
  failed: Count,
  failures: Schema.Array(
    Schema.Struct({ status: Schema.NullOr(Count), count: Count })
  ),
});
const Overview = Schema.Struct({
  from: Instant,
  to: Instant,
  timezone: TimeZone,
  previous: Span,
  comparisonComplete: Schema.optionalKey(Schema.Boolean),
  comparison: Schema.optionalKey(
    Schema.Struct({
      currentMs: Count,
      previousMs: Count,
      currentDaily: Schema.optionalKey(Schema.Array(Group)),
    })
  ),
  readFrom: Instant,
  asOf: Timestamp,
  retainedFirstAt: Schema.optionalKey(Timestamp),
  coverage: Schema.Struct({ sources: Schema.Array(Source) }),
  historyCoverage: Schema.Struct({
    from: Instant,
    to: Instant,
    knownDays: Schema.Array(Day),
    gapDays: Schema.Array(Day),
  }),
  daily: Schema.Array(Group),
  previousDaily: Schema.Array(Group),
  heatmap: Heatmap,
  incidents: Incidents,
  partial: Schema.Boolean,
});
const Series = Schema.Struct({
  timezone: TimeZone,
  status: Schema.Literals(["available", "unavailable"]),
  groups: Schema.Array(Group),
  reason: Schema.optionalKey(Schema.String),
});

const AccountSeries = Schema.Struct({
  key: Schema.Struct({ provider: Provider, account: Provider }),
  accountDisplay: Schema.optionalKey(
    Schema.Struct({
      kind: Schema.Literals([
        "current",
        "imported-only",
        "unknown",
        "no-account-recorded",
        "former",
      ]),
      email: Schema.optionalKey(
        Schema.String.annotate({
          description:
            "The account email, returned only to the gateway worker and its console page.",
        })
      ),
      index: Schema.optionalKey(
        Schema.String.annotate({
          description:
            "The current account's `index`, also where the group goes by an imported id. Returned with the email only.",
        })
      ),
      label: Schema.optionalKey(Schema.String),
    })
  ),
  buckets: Schema.Array(Bucket),
});

export const usageOverview = defineFunction({
  id: "gateway::usage::overview",
  description:
    "Daily totals by lab, the previous comparable range, recorded heatmap and recent failures. Bounds are start-inclusive and end-exclusive.",
  input: Range,
  output: Overview,
  error: Schema.Union([HistoryReadFailure, DestinationNotAllowed]),
  readOnly: true,
});

export const usageSeries = defineFunction({
  id: "gateway::usage::series",
  description:
    "Daily totals by model within the same start-inclusive, end-exclusive usage range.",
  input: Range,
  output: Series,
  error: Schema.Union([HistoryReadFailure, DestinationNotAllowed]),
  readOnly: true,
});

export const usageForecast = defineFunction({
  id: "gateway::usage::forecast",
  description:
    "Usage projections and capacity outlook per lab as of the end of the usage range.",
  input: Range,
  output: Schema.Struct({
    forecasts: Forecasts,
    capacity: Schema.NullOr(Capacity),
  }),
  error: Schema.Union([HistoryReadFailure, DestinationNotAllowed]),
  readOnly: true,
});

const AccountsUsage = Schema.Struct({
  timezone: TimeZone,
  groups: Schema.Array(AccountSeries),
  asOf: Timestamp,
  next: Schema.NullOr(Schema.String),
});
export const usageAccounts = defineFunction({
  callerBound: {
    no: "Only the gateway's own page sees the accounts' emails; everyone else gets the same answer without them.",
  },
  id: "gateway::usage::accounts",
  description:
    "Daily usage by account and lab, including former, imported and unattributed usage. Follow next to complete the range.",
  input: Range.mapFields((fields) => ({
    ...fields,
    cursor: Schema.optionalKey(Schema.String),
  })),
  output: AccountsUsage,
  error: Schema.Union([HistoryReadFailure, DestinationNotAllowed]),
  readOnly: true,
});

const StatusInput = Schema.Struct({
  instance: Schema.optionalKey(Schema.String),
});
const Status = Schema.Struct({
  timezone: TimeZone,
  firstAt: Timestamp,
  lastAt: Timestamp,
  rows: Count,
  importedRows: Count,
  liveRows: Count,
  unattributedChatGPTSince: Schema.optionalKey(Instant),
  lastImportAt: Timestamp,
  sources: Schema.Array(Source),
  configured: Schema.optionalKey(Schema.Boolean),
  endedAt: Schema.optionalKey(
    Instant.annotate({
      description:
        "How far the history runs when the gateway no longer imports or records usage.",
    })
  ),
  unfinished: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "Beside endedAt: the first fetch has not finished, so older requests are still missing.",
    })
  ),
  lastError: Schema.optionalKey(Schema.NullOr(Schema.String)),
  rowsByMonth: Schema.optionalKey(
    Schema.Array(Schema.Struct({ month: Schema.String, rows: Count }))
  ),
});
export const historyStatus = defineFunction({
  id: "gateway::history::status",
  description:
    "Reports how much usage history is retained, including the source, row counts by month, the last completed sync and its last error.",
  input: StatusInput,
  output: Status,
  error: Schema.Union([HistoryReadFailure, DestinationNotAllowed]),
  readOnly: true,
});

export const historySync = defineFunction({
  id: "gateway::history::sync",
  description:
    "Updates the gateway's retained usage history from CPA Manager Plus.",
  input: StatusInput.mapFields((fields) => ({
    ...fields,
    reconcile: Schema.optionalKey(Schema.Boolean),
  })),
  output: Schema.Struct({ rowsAdded: Count }),
  error: Schema.Union([HistoryReadFailure, DestinationNotAllowed]),
  internal: true,
  // Reads Manager Plus and writes only the worker's own history file; reaches nobody else.
  onBehalf: "nobody_else",
});

export type UsageRange = typeof Range.Type;
export type UsageOverview = typeof Overview.Type;
export type UsageSeries = typeof Series.Type;
export type UsageForecastResult = typeof usageForecast.output.Type;
export type UsageAccountPage = typeof AccountsUsage.Type;
export type UsageAccountSeries = typeof AccountSeries.Type;
export type HistoryStatus = typeof Status.Type;
export type UsageSummaryBucket = typeof Bucket.Type;
export type UsageSummaryGroup = typeof Group.Type;
export type UsageSummaryHeatmap = typeof Heatmap.Type;
export interface UsageDay {
  readonly day: string;
  readonly value: number | null;
  readonly requests: number;
}
