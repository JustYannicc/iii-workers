/* oxlint-disable max-classes-per-file -- Both typed failures belong to the list contract. */
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

export const Millis = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: 253_402_300_799_999 })
);
/** An id of iii's. A client may choose a chat's, so nothing but its length is asked of it. */
export const Id = Schema.NonEmptyString.check(Schema.isMaxLength(512));

/** A stretch of time in Unix milliseconds: `from` is in it, `to` is not. */
export interface Window {
  readonly from: number;
  readonly to: number;
}
export const within = ({ from, to }: Window, at: number) =>
  from <= at && at < to;

export class InvalidWindow extends Schema.TaggedError<InvalidWindow>()(
  "InvalidWindow",
  {
    maximumHours: Schema.Int,
  }
) {
  override get message() {
    return `Expected two times with their zone, such as 2026-01-31T00:00:00+01:00, from before to, at most ${this.maximumHours} hours apart.`;
  }
}

export class SettingsNotReady extends Schema.TaggedError<SettingsNotReady>()(
  "SettingsNotReady",
  {}
) {
  override readonly message = "Retry after the worker loads its settings.";
}

const Source = Schema.Literals(["chats", "waiting", "github"]);
const ItemSchema = Schema.Struct({
  source: Source,
  id: Schema.String,
  at: Schema.String.annotate({ description: "ISO 8601, in UTC." }),
  kind: Schema.Literals(["chat", "waiting", "opened", "merged", "checks"]),
  outcome: Schema.Literals([
    "running",
    "finished",
    "failed",
    "stopped",
    "asked",
    "continues",
    "waiting",
    "opened",
    "merged",
    "unknown",
  ]),
  title: Schema.optionalKey(
    Schema.String.annotate({ description: "The chat's title." })
  ),
  agent: Schema.optionalKey(
    Schema.String.annotate({
      description: "What runs the chat, such as iii, claude-code or acp-codex.",
    })
  ),
  turns: Schema.optionalKey(
    Schema.Int.annotate({
      description: "How many turns of the chat ran in the window.",
    })
  ),
  waiting_for: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "What the person is asked for, such as question or approval.",
    })
  ),
  check_count: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  waiting_on: Schema.optionalKey(Schema.Literals(["person", "checks"])),
  evidence: Schema.Struct({
    function_id: Schema.Literals([
      "harness::on-turn-started",
      "harness::on-turn-completed",
      "session::list",
      "harness::needs-you::list",
      "github::pr::list",
      "github::pr::view",
      "github::pr::checks",
    ]),
    session_id: Schema.optionalKey(Id),
    turn_id: Schema.optionalKey(Id),
    url: Schema.optionalKey(Schema.String),
    author: Schema.optionalKey(Id),
  }),
});
/** An item as the sources give it, its time still in Unix milliseconds. */
export type Item = Omit<typeof ItemSchema.Type, "at"> & { readonly at: number };

const CoverageSchema = Schema.Struct({
  source: Source,
  status: Schema.Literals(["complete", "partial", "unknown"]),
  reason: Schema.Literals([
    "recorded",
    "not_recorded_yet",
    "interrupted",
    "snapshot_only",
    "unavailable",
    "page_limit",
    "row_limit",
    "not_configured",
    "search_limited",
    "missing_details",
  ]),
  gaps: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ from: Schema.String, to: Schema.String })
    ).annotate({
      description:
        "When a turn of a chat may have begun or ended unseen, ISO 8601 in UTC.",
    })
  ),
});
export type Coverage = typeof CoverageSchema.Type;

export interface Contribution {
  readonly items: readonly Item[];
  readonly coverage: Coverage;
}

export const list = defineFunction({
  id: "agent-activity::list",
  title: "What the agents did",
  description:
    "What the agents' chats did in a stretch of time, one item per chat with its title and how it stood at the end of it, what waits on the person now, and pull requests of configured agents. Work out from and to in the person's time zone. Check each source's coverage before saying that something did not happen.",
  readOnly: true,
  input: Schema.Struct({
    from: Schema.String.annotate({
      description:
        "Start, in the stretch: ISO 8601 with a zone, such as 2026-01-31T00:00:00+01:00.",
    }),
    to: Schema.String.annotate({
      description: "End, no longer in the stretch: ISO 8601 with a zone.",
    }),
  }),
  output: Schema.Struct({
    items: Schema.Array(ItemSchema),
    coverage: Schema.Array(CoverageSchema),
  }),
  error: Schema.Union([InvalidWindow, SettingsNotReady]),
});

/** What the harness says of a turn that began or ended. The words of both are in its events and not taken. */
const TurnSchema = Schema.Struct({
  session_id: Id,
  turn_id: Id,
  timestamp: Millis,
  // Of an end only.
  status: Schema.optionalKey(Schema.String),
  terminal: Schema.optionalKey(Schema.Boolean),
  open_asks: Schema.optionalKey(Schema.Int),
  parent: Schema.optionalKey(Schema.Json),
  parent_session_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type Turn = typeof TurnSchema.Type;

export const onTurn = defineFunction({
  title: "Note that a chat's turn began or ended",
  callerBound: true,
  id: "agent-activity::on-turn",
  description:
    "Notes that a turn of a chat began or ended: its ids, time and outcome, never its words. Observes harness::on-turn-started and harness::on-turn-completed; agents do not call it.",
  onBehalf: "nobody_else",
  input: Schema.Struct({ output: TurnSchema }),
  output: Schema.Struct({ noted: Schema.Boolean }),
  // Not private: the engine delivers no observation to a private function. Its handler acts only on
  // an activation of this worker's own observers.
});
