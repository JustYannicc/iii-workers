import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

import { present } from "../fields.ts";
import type { HistoryStatus } from "../history-contract.ts";
import { checkpointOf, progressOf } from "./history-db.ts";
import { iso } from "./history-queries.ts";
import type { Interval } from "./history-queries.ts";

const timestamp = (at: number | null | undefined) =>
  at === null || at === undefined ? null : iso(at);

const time = Schema.NullOr(Schema.Int);
const decodeBounds = Schema.decodeUnknownSync(
  Schema.Struct({ first: time, last: time })
);
const decodeMonths = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({
      month: Schema.String,
      rows: Schema.Int,
    })
  )
);

export const readStatus = (
  db: DatabaseSync,
  source: string,
  timeZone: string,
  isEnded = false
): HistoryStatus => {
  const progress = progressOf(db, source);
  const bounds = decodeBounds(
    db
      .prepare(
        "SELECT (SELECT min(at) FROM events WHERE source = ?) AS first, (SELECT max(at) FROM events WHERE source = ?) AS last"
      )
      .get(source, source)
  );
  const rowsByMonth = decodeMonths(
    db
      .prepare(`
    SELECT substr(day, 1, 7) AS month, sum(requests) AS rows FROM days WHERE source = ? GROUP BY month ORDER BY month
  `)
      .all(source)
  );
  const rows = rowsByMonth.reduce((total, month) => total + month.rows, 0);
  const firstAt = timestamp(bounds.first);
  const lastAt = timestamp(bounds.last);
  const isUnfinished = isEnded && (progress?.covered_to ?? null) === null;
  const end =
    timestamp(progress?.covered_to ?? checkpointOf(progress)?.to) ?? undefined;
  return {
    configured: true,
    timezone: timeZone,
    firstAt,
    lastAt,
    lastImportAt: timestamp(progress?.synced),
    lastError: progress?.error ?? null,
    ...present({
      endedAt: isEnded ? end : undefined,
      unfinished: isUnfinished && end !== undefined ? true : undefined,
    }),
    rowsByMonth,
    rows,
    importedRows: rows,
    liveRows: 0,
    sources: [{ source: "CPA Manager Plus", kind: "import", firstAt, lastAt }],
  };
};

/** Complete spans of event time from finished imports and the committed part of a running import. */
export const readCoverage = (
  db: DatabaseSync,
  source: string
): readonly Interval[] => {
  const progress = progressOf(db, source);
  const active = checkpointOf(progress);
  const completed =
    progress === undefined ||
    progress.started === null ||
    progress.covered_to === null
      ? null
      : { from: progress.started, to: progress.covered_to };
  const committed =
    active === null || active.position === null
      ? null
      : { from: active.position.ms + 1, to: active.to };
  if (completed === null) {
    return committed === null ? [] : [committed];
  }
  if (committed === null) {
    return [completed];
  }
  return completed.to < committed.from
    ? [completed, committed]
    : [
        {
          from: Math.min(completed.from, committed.from),
          to: Math.max(completed.to, committed.to),
        },
      ];
};
