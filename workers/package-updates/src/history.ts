import { Effect, Option, Schema } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";
import { stateGet } from "iii-effect/state";

import { EventName, history, HistoryUnavailable } from "./contracts.ts";
import type {
  HistoryEntry,
  HistoryWindow,
  VersionChange,
} from "./contracts.ts";

const RecordSchema = Schema.Struct({
  time: Schema.String,
  event: Schema.Unknown,
  level: Schema.Literals(["info", "warn", "error"]),
  summary: Schema.String,
});
type UpdateRecord = typeof RecordSchema.Type;
const decodeRecord = Schema.decodeUnknownOption(RecordSchema);
const decodeEvent = Schema.decodeUnknownOption(EventName);
const timestamp =
  /^\d{4}-\d{2}-\d{2}T[0-2]\d:[0-5]\d:[0-5]\d(?:Z|[+-]\d{2}:\d{2})$/u;
const ready = / \(ready after \d+s\)$/u;
const transition =
  /^(?<name>[a-z0-9][a-z0-9-]{0,127}) (?<previous>\d+\.\d+\.\d+) -> (?<next>\d+\.\d+\.\d+)$/u;

// Date.parse normalizes invalid calendar days and 24:00 into the next day.
export const instant = (time: string) => {
  if (!timestamp.test(time)) {
    return null;
  }
  const local = time.slice(0, 19);
  const utc = new Date(`${local}Z`);
  const at = Date.parse(time);
  return Number.isFinite(at) && utc.toISOString().startsWith(local) && at >= 0
    ? at
    : null;
};

// Only the updater's entire successful completion line proves the listed changes.
// Reject truncated lines, ambiguous batches and extra text as a unit.
const installed = (summary: string) => {
  if (summary.length >= 2000 || !ready.test(summary)) {
    return null;
  }
  const changes: VersionChange[] = [];
  const seen = new Set<string>();
  for (const part of summary.replace(ready, "").split(", ")) {
    const fields = transition.exec(part)?.groups;
    if (
      fields?.name === undefined ||
      fields.previous === undefined ||
      fields.next === undefined ||
      fields.previous === fields.next ||
      seen.has(fields.name)
    ) {
      return null;
    }
    seen.add(fields.name);
    changes.push({
      name: fields.name,
      previous: fields.previous,
      next: fields.next,
    });
  }
  return changes;
};

const classify = (
  event: HistoryEntry["event"],
  level: UpdateRecord["level"]
): HistoryEntry["outcome"] => {
  if (
    event === "unknown" ||
    event === "applied-unchecked" ||
    event === "applied"
  ) {
    return "unknown";
  }
  if (
    level === "error" ||
    event === "rolled-back" ||
    event === "backup-failed"
  ) {
    return "failed";
  }
  return event === "held" || event === "skipped" ? "skipped" : "reported";
};

const entry = (
  row: UpdateRecord,
  { from, to }: HistoryWindow
): HistoryEntry[] => {
  const at = instant(row.time);
  if (at === null || at < from || at >= to) {
    return [];
  }
  const event = Option.getOrElse(
    decodeEvent(row.event),
    () => "unknown" as const
  );
  if (event === "applied" && row.level === "info") {
    const changes = installed(row.summary);
    if (changes) {
      return [{ at, event, outcome: "applied", changes }];
    }
  }
  return [{ at, event, outcome: classify(event, row.level), changes: [] }];
};

export const historyLive = implement(history, (window) =>
  Effect.gen(function* readHistory() {
    const data = yield* call(stateGet, {
      key: "history",
      scope: "iii-update",
    }).pipe(Effect.mapError(() => new HistoryUnavailable({})));
    const items = Array.isArray(data)
      ? data.slice(0, 100).flatMap((raw) =>
          Option.match(decodeRecord(raw), {
            onNone: () => [],
            onSome: (row) => entry(row, window),
          })
        )
      : [];
    const coverage = items.some((item) => item.outcome !== "unknown")
      ? ("partial" as const)
      : ("unknown" as const);
    const log = yield* EvlogLogger;
    log.set({ updates: { coverage, count: items.length } });
    return { coverage, items };
  })
);
