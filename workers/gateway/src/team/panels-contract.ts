/* oxlint-disable max-classes-per-file -- the two ways a team panel's read fails, a few lines each. */
// The team panels' reads: what the gateway's page in a managed team pool may show, and nothing
// more. Safe to import into the page: it names no other worker's functions.
import * as Schema from "effect/Schema";
import { CallFailed, defineFunction } from "iii-effect/contract";
import { StatusView } from "watch/report";

// The page-safe view watch::status answers, as the Watch worker defines it (`watch/report` holds
// no function ids, so the page may import it). In v1 it carries no exact capacity figure:
// `deficit`, `exhaustionAt`, `exactAt` and `unit` are null-only, incident kinds are the three
// independent health checks, and the gateway refuses any answer that breaks that shape.
export { StatusView } from "watch/report";
export type ProviderView = StatusView["providers"][number];
export type IncidentView = StatusView["incidents"][number];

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
