/* oxlint-disable max-classes-per-file, no-redeclare -- the two ways a team panel's read fails, a few lines each; a schema and its type share a name. */
// The team panels' reads: what the gateway's page in a managed team pool may show, and nothing
// more. Safe to import into the page: it names no other worker's functions. The callee and its
// contract are in pending-sources.ts until its owner lands.
import * as Schema from "effect/Schema";
import { CallFailed, defineFunction } from "iii-effect/contract";

// The page-safe view of watch::status, field for field and in the same order. Replaced by
// `StatusView` from `watch/report` when that lands. In v1 watch::status publishes no exact capacity
// figure: `deficit`, `exhaustionAt`, `exactAt` and `unit` (which only labelled them) are always
// null, and the gateway refuses an answer that carries any of them, so none can reach a page.

const absent = (what: string) =>
  Schema.Null.annotate({
    description: `${what}; always null in v1, which publishes no exact capacity figure`,
  });

export const ProviderView = Schema.Struct({
  deficit: absent("How far draw outruns what is left before the reset"),
  exactAt: absent(
    "The quarter end of the reading behind deficit and exhaustionAt"
  ),
  exhaustionAt: absent("When the provider runs out"),
  healthy: Schema.Int.annotate({
    description:
      "Healthy accounts, by connection and health-check state only: quota exhaustion, rate-limit holds and saturation never change it",
  }),
  level: Schema.Literals(["ok", "tight", "exhausted", "unknown"]).annotate({
    description:
      "The availability level, the one capacity signal published: it follows thresholds and nothing finer",
  }),
  nextResetAt: Schema.NullOr(Schema.Int).annotate({
    description: "The next useful reset, UTC milliseconds",
  }),
  paid: Schema.Int.annotate({ description: "Paid accounts" }),
  provider: Schema.String,
  unit: absent("The unit of the exact figures"),
});
export type ProviderView = typeof ProviderView.Type;

export const IncidentView = Schema.Struct({
  kind: Schema.Literals(["disconnected", "readings", "heartbeat"]).annotate({
    description:
      "What an independent health check found; no incident opened by members' own requests is published in v1",
  }),
  openedAt: Schema.Null,
  provider: Schema.String,
  severity: Schema.Literals(["warning", "critical"]),
  updatedAt: Schema.Null,
});
export type IncidentView = typeof IncidentView.Type;

export const StatusView = Schema.Struct({
  asOf: Schema.NullOr(Schema.Int).annotate({
    description: "When the view was read, floored to the 15-minute grid",
  }),
  incidents: Schema.Array(IncidentView),
  providers: Schema.Array(ProviderView),
});
export type StatusView = typeof StatusView.Type;

export class TeamNotConfigured extends Schema.TaggedError<TeamNotConfigured>()(
  "TeamNotConfigured",
  {}
) {}

// The source answered something other than the closed shape the page may show.
export class UnexpectedTeamAnswer extends Schema.TaggedError<UnexpectedTeamAnswer>()(
  "UnexpectedTeamAnswer",
  {}
) {}

export const teamHealth = defineFunction({
  callers: "app",
  description:
    "The team pool's health as the Watch worker publishes it, handed on unchanged: per provider its availability level, account counts and next reset (no exact capacity figure in v1); health incidents without times. Reads only.",
  error: Schema.Union([TeamNotConfigured, UnexpectedTeamAnswer, CallFailed]),
  id: "gateway::team::health",
  input: Schema.Struct({}),
  internal: true,
  output: StatusView,
  readOnly: true,
});
