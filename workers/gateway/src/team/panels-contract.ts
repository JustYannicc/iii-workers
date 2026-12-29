/* oxlint-disable max-classes-per-file -- the ways a team panel's read fails, a few lines each. */
// The team panels' reads: what the gateway's page in a managed team pool may show, and nothing
// more. Safe to import into the page: it names no other worker's functions.
import * as Schema from "effect/Schema";
import { ClaudeWeeksView } from "health-contract/claude-weeks";
import {
  dashboardInputChecks,
  EmptyDashboardInput,
} from "health-contract/dashboard-input";
import {
  ForecastAdditionLimit,
  ForecastInput,
  ForecastView as forecastView,
} from "health-contract/forecast-view";
import { GaugeInput, GaugeView } from "health-contract/gauges";
import { LiveLimitsView } from "health-contract/live-limits";
import { PlanningStatusView } from "health-contract/planning-status";
import { ToolsView } from "health-contract/tools";
import { UsageView, UsageWindow } from "health-contract/usage";
import { StatusView as healthView } from "health-contract/view";
import { CallFailed, defineFunction } from "iii-effect/contract";

// The page shares the view with Watch without importing the function id.
// `deficit`, `exhaustionAt`, `exactAt` and `unit` are null-only, incident kinds are the three
// independent health checks, and the gateway refuses any answer that breaks that shape.
export { StatusView } from "health-contract/view";
export type StatusView = typeof healthView.Type;
export type ProviderView = StatusView["providers"][number];
export type IncidentView = StatusView["incidents"][number];
// The capacity forecast, as Watch publishes it: the figures derived from measured usage are null
// unless Watch decides otherwise, in one place of its own.
export { ForecastView } from "health-contract/forecast-view";
export type ForecastView = typeof forecastView.Type;
export type ForecastProviderView =
  ForecastView["stages"][number]["providers"][number];

export class TeamNotConfigured extends Schema.TaggedError<TeamNotConfigured>()(
  "TeamNotConfigured",
  {}
) {}

// The source answered something other than the closed shape the page may show.
export class UnexpectedTeamAnswer extends Schema.TaggedError<UnexpectedTeamAnswer>()(
  "UnexpectedTeamAnswer",
  {}
) {}

export const teamLiveLimits = defineFunction({
  callers: "app",
  description:
    "Read pooled subscription balances and next resets for the administrator dashboard.",
  error: Schema.Union([TeamNotConfigured, UnexpectedTeamAnswer, CallFailed]),
  id: "gateway::team::live-limits",
  input: EmptyDashboardInput,
  internal: true,
  observable: false,
  output: LiveLimitsView,
  readOnly: true,
});

export const teamClaudeWeeks = defineFunction({
  callers: "app",
  description:
    "Read grouped Claude weekly limits and reset times for the administrator dashboard.",
  error: Schema.Union([TeamNotConfigured, UnexpectedTeamAnswer, CallFailed]),
  id: "gateway::team::claude-weeks",
  input: EmptyDashboardInput,
  internal: true,
  observable: false,
  output: ClaudeWeeksView,
  readOnly: true,
});

export const teamPlanningStatus = defineFunction({
  callers: "app",
  description:
    "Read Watch planning time and history warnings for the administrator dashboard.",
  error: Schema.Union([TeamNotConfigured, UnexpectedTeamAnswer, CallFailed]),
  id: "gateway::team::planning-status",
  input: EmptyDashboardInput,
  internal: true,
  observable: false,
  output: PlanningStatusView,
  readOnly: true,
});

export const teamHealth = defineFunction({
  callers: "app",
  description:
    "Read provider availability, account counts, calendar resets and incidents without times. Unrecognised levels appear as unknown.",
  error: Schema.Union([TeamNotConfigured, UnexpectedTeamAnswer, CallFailed]),
  id: "gateway::team::health",
  input: Schema.Struct({}),
  internal: true,
  output: healthView,
  readOnly: true,
});

// The source module also defines its function id. Keep that out of the page
// and check the incoming answer against the source's Status in panel-pool.
const Reason = Schema.Literals([
  "starting",
  "access_unavailable",
  "ledger_unavailable",
  "busy",
  "draining",
  "stopped",
]);
const poolFields = Schema.Struct({
  protocol: Schema.Literal(1),
  ready: Schema.Boolean,
  reason: Schema.optionalKey(Reason),
});

const poolStatus: Schema.Codec<typeof poolFields.Type> = Schema.StructWithRest(
  poolFields,
  [Schema.Record(Schema.String, Schema.Unknown)]
).check(
  Schema.isPropertyNames(Schema.Literals(Object.keys(poolFields.fields)))
);

export const teamPool = defineFunction({
  callers: "app",
  description:
    "Whether the team pool is ready to serve requests, with its reason when unavailable.",
  error: Schema.Union([TeamNotConfigured, UnexpectedTeamAnswer, CallFailed]),
  id: "gateway::team::pool",
  input: EmptyDashboardInput,
  internal: true,
  output: poolStatus,
  readOnly: true,
});

// A closed, non-sensitive reason that survives redacted failures.
export class GaugeRetry extends Schema.TaggedError<GaugeRetry>()("GaugeRetry", {
  reason: Schema.Literals(["busy", "timeout"]),
}) {}

export const teamGauges = defineFunction({
  callers: "app",
  description:
    "Read the current pool's projected spare quota and reserve by provider.",
  error: Schema.Union([
    TeamNotConfigured,
    UnexpectedTeamAnswer,
    GaugeRetry,
    CallFailed,
  ]),
  id: "gateway::team::gauges",
  input: GaugeInput,
  internal: true,
  output: GaugeView,
  readOnly: true,
});

export const teamTools = defineFunction({
  callers: "app",
  description: "Read released pool tool counts for four closed UTC weeks.",
  error: Schema.Union([TeamNotConfigured, UnexpectedTeamAnswer, CallFailed]),
  id: "gateway::team::tools",
  input: EmptyDashboardInput,
  internal: true,
  output: ToolsView,
  readOnly: true,
});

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

// Check the wire keys before decoding again to drop iii's field.
const forecastInput: Schema.Codec<typeof ForecastInput.Type> =
  Schema.StructWithRest(ForecastInput, [
    Schema.Record(Schema.String, Schema.Unknown),
  ])
    .check(...dashboardInputChecks(Object.keys(ForecastInput.fields)))
    .pipe(Schema.decodeTo(ForecastInput));

// Keep the busy signal intact even without a failure-detail reference.
export class ForecastRetry extends Schema.TaggedError<ForecastRetry>()(
  "ForecastRetry",
  { reason: Schema.Literal("busy") }
) {}

export const teamForecast = defineFunction({
  callers: "app",
  description:
    "The team pool's capacity forecast as the Watch worker publishes it, handed on unchanged: per provider, the accounts current enrolment needs and what each asked addition of people would need, with cost. Reads only.",
  error: Schema.Union([
    TeamNotConfigured,
    UnexpectedTeamAnswer,
    ForecastAdditionLimit,
    ForecastRetry,
    CallFailed,
  ]),
  id: "gateway::team::forecast",
  input: forecastInput,
  internal: true,
  output: forecastView,
  readOnly: true,
});
