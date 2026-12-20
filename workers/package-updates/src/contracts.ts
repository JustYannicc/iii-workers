import * as Schema from "effect/Schema";
import { CallFailed, defineFunction } from "iii-effect/contract";

const Release = Schema.Struct({
  current: Schema.NonEmptyString,
  latest: Schema.NullOr(Schema.NonEmptyString),
  name: Schema.NonEmptyString,
  reason: Schema.NonEmptyString,
});

export const Report = Schema.Struct({
  checkedAt: Schema.NonEmptyString,
  message: Schema.String,
  packages: Schema.Array(Release),
});
export type UpdateReport = typeof Report.Type;

export const status = defineFunction({
  description:
    "Read the latest package update report. Null means no report is available.",
  error: CallFailed,
  id: "package-updates::status",
  input: Schema.Struct({}),
  output: Schema.NullOr(Report),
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
