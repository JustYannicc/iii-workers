import * as Schema from "effect/Schema";
import { CallFailed, defineFunction } from "iii-effect/contract";

// iii's Workers page drops a whole report over either limit (its README, "Optional registry update
// notes"), so status.ts holds the report to them.
export const MAX_REASON = 500;
export const MAX_PACKAGES = 1000;

export const Release = Schema.Struct({
  current: Schema.NonEmptyString,
  latest: Schema.NullOr(Schema.NonEmptyString),
  name: Schema.NonEmptyString,
  reason: Schema.NonEmptyString.check(Schema.isMaxLength(MAX_REASON)),
});

export const Report = Schema.Struct({
  checkedAt: Schema.NonEmptyString,
  message: Schema.String,
  packages: Schema.Array(Release).check(Schema.isMaxLength(MAX_PACKAGES)),
});
export type UpdateReport = typeof Report.Type;

export const status = defineFunction({
  title: "Show the latest package update",
  description:
    "Read the latest package update report. Null means no report is available.",
  error: CallFailed,
  id: "package-updates::status",
  input: Schema.Struct({}),
  output: Schema.NullOr(Report),
  readOnly: true,
});

const Changed = Schema.Struct({
  cause: Schema.Literals(["report", "observer"]).annotate({
    description:
      "report: the report changed. observer: somebody new listens, and the report may be the same.",
  }),
});

/** The event iii's Workers page observes. It ignores the payload and reads status again. */
export const onChanged = defineFunction({
  description:
    "Called by package-updates when the report changed, and once when a new observer arrives. Observe it and read package-updates::status again; only package-updates calls it.",
  id: "package-updates::on-changed",
  input: Changed,
  output: Changed,
  private: true,
});

/** The target of both observers behind the event (events.ts). */
export const lookAgain = defineFunction({
  description:
    "Told by the state worker that the updater wrote its report, or by the engine that somebody new observes package-updates::on-changed; raises that event when due. Not for agents.",
  error: CallFailed,
  id: "package-updates::look-again",
  input: Schema.Struct({
    /** What was written; absent when an observer arrived. */
    input: Schema.optional(
      Schema.Struct({ new_value: Schema.Unknown, old_value: Schema.Unknown })
    ),
  }),
  internal: true,
  output: Schema.Struct({}),
  readOnly: true,
});

const Millis = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: 253_402_300_799_999 })
);
const Window = Schema.Struct({
  from: Millis.annotate({
    description: "Inclusive start in Unix milliseconds.",
  }),
  to: Millis.annotate({ description: "Exclusive end in Unix milliseconds." }),
}).check(
  Schema.makeFilter(
    ({ from, to }) =>
      (from < to && to - from <= 604_800_000) ||
      "Specify a positive interval of at most seven days."
  )
);
export type HistoryWindow = typeof Window.Type;

const Transition = Schema.Struct({
  name: Schema.String,
  previous: Schema.String,
  next: Schema.String,
});
export type VersionChange = typeof Transition.Type;

export const EventName = Schema.Literals([
  "report-only",
  "up-to-date",
  "behind",
  "refused",
  "pinned-behind",
  "stock-ahead",
  "stock",
  "node",
  "hold",
  "held",
  "release",
  "retry",
  "applied",
  "rolled-back",
  "backup-failed",
  "skipped",
  "applied-unchecked",
  "unknown",
]);
const Entry = Schema.Struct({
  at: Millis,
  event: EventName,
  outcome: Schema.Literals([
    "reported",
    "applied",
    "failed",
    "skipped",
    "unknown",
  ]),
  changes: Schema.Array(Transition),
});
export type HistoryEntry = typeof Entry.Type;

export class HistoryUnavailable extends Schema.TaggedError<HistoryUnavailable>()(
  "HistoryUnavailable",
  {}
) {
  override readonly message = "Could not read updater history from state.";
}

export const history = defineFunction({
  title: "List recent package updates",
  id: "package-updates::history",
  description:
    "Read recent updater events in [from, to) over at most seven days. Only applied events list installed changes. History may have gaps.",
  readOnly: true,
  input: Window,
  output: Schema.Struct({
    coverage: Schema.Literals(["partial", "unknown"]),
    items: Schema.Array(Entry),
  }),
  error: HistoryUnavailable,
});
