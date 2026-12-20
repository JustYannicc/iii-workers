/* oxlint-disable max-classes-per-file -- Both typed failures belong to the list contract. */
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

export const Millis = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: 253_402_300_799_999 })
);
export const Id = Schema.String.check(
  Schema.isPattern(/^[a-zA-Z0-9_.:@~-]{1,192}$/u)
);

const WindowSchema = Schema.Struct({
  from: Millis.annotate({
    description: "Inclusive start in Unix milliseconds.",
  }),
  to: Millis.annotate({ description: "Exclusive end in Unix milliseconds." }),
});
export type Window = typeof WindowSchema.Type;
export const within = ({ from, to }: Window, at: number) =>
  from <= at && at < to;

export class InvalidWindow extends Schema.TaggedError<InvalidWindow>()(
  "InvalidWindow",
  {
    maximumHours: Schema.Int,
  }
) {
  override get message() {
    return `Expected from < to and at most ${this.maximumHours} hours.`;
  }
}

export class SettingsNotReady extends Schema.TaggedError<SettingsNotReady>()(
  "SettingsNotReady",
  {}
) {
  override readonly message = "Retry after the worker loads its settings.";
}

const Source = Schema.Literals([
  "sessions",
  "approvals",
  "questions",
  "children",
  "github",
  "t3",
]);
const ItemSchema = Schema.Struct({
  source: Source,
  id: Schema.String,
  at: Millis,
  kind: Schema.Literals([
    "session",
    "approval",
    "question",
    "child_report",
    "opened",
    "merged",
    "checks",
  ]),
  outcome: Schema.Literals([
    "finished",
    "failed",
    "running",
    "stopped",
    "waiting",
    "opened",
    "merged",
    "unknown",
  ]),
  check_count: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  waiting_on: Schema.optionalKey(
    Schema.Literals(["person", "checks", "agent"])
  ),
  evidence: Schema.Struct({
    function_id: Schema.Literals([
      "session::list",
      "approval::list-pending",
      "harness::ask::list",
      "harness::observers::list",
      "github::pr::list",
      "github::pr::view",
      "github::pr::checks",
    ]),
    session_id: Schema.optionalKey(Id),
    turn_id: Schema.optionalKey(Id),
    function_call_id: Schema.optionalKey(Id),
    question_id: Schema.optionalKey(Id),
    observer_id: Schema.optionalKey(Id),
    child_session_id: Schema.optionalKey(Id),
    url: Schema.optionalKey(Schema.String),
    author: Schema.optionalKey(Id),
  }),
});
export type Item = typeof ItemSchema.Type;

const CoverageSchema = Schema.Struct({
  source: Source,
  status: Schema.Literals(["complete", "partial", "unknown"]),
  reason: Schema.Literals([
    "exhausted",
    "snapshot_only",
    "unavailable",
    "page_limit",
    "row_limit",
    "invalid_page",
    "session_limit",
    "not_configured",
    "not_connected",
    "search_limited",
    "missing_details",
  ]),
});
export type Coverage = typeof CoverageSchema.Type;

export interface Contribution {
  items: Item[];
  coverage: Coverage;
}

export const list = defineFunction({
  id: "agent-activity::list",
  description:
    "List agent outcomes and outstanding waits in a time window. Check each source's coverage before drawing conclusions.",
  readOnly: true,
  input: WindowSchema,
  output: Schema.Struct({
    items: Schema.Array(ItemSchema),
    coverage: Schema.Array(CoverageSchema),
  }),
  error: Schema.Union([InvalidWindow, SettingsNotReady]),
});
