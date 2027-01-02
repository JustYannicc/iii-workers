import type { DatabaseSync } from "node:sqlite";

import { present } from "../fields.ts";
import type { HistoryStatus } from "../history-contract.ts";
import { checkpointOf, progressOf } from "./history-db.ts";
import { iso } from "./history-queries.ts";
import type { Interval } from "./history-queries.ts";
import { readTotals } from "./history-totals.ts";
import { recordingSpans } from "./own-history.ts";

const timestamp = (at: number | null | undefined) =>
  at === null || at === undefined ? null : iso(at);

const empty = { rows: 0, first_import: null, latest: null, unattributed: 0 };

const sourceTotals = (
  db: DatabaseSync,
  source: string,
  spans: readonly Interval[]
) => {
  const { totals, months } = readTotals(db, source);
  const {
    rows: importedRows,
    first_import: firstImport,
    latest: lastImport,
  } = totals.find((row) => row.kind === "import") ?? empty;
  const {
    rows: liveRows,
    latest: last,
    unattributed,
  } = totals.find((row) => row.kind === "gateway") ?? empty;
  const first = spans[0]?.from ?? null;
  const sources: HistoryStatus["sources"][number][] = [
    {
      source: "CPA Manager Plus",
      kind: "import",
      firstAt: timestamp(firstImport),
      lastAt: timestamp(lastImport),
    },
  ];
  if (liveRows || spans.length) {
    sources.push({
      source: "Gateway",
      kind: "gateway",
      firstAt: timestamp(first),
      lastAt: timestamp(last),
    });
  }
  const starts = [firstImport, first].filter((at) => at !== null);
  const ends = [lastImport, last].filter((at) => at !== null);
  return {
    sources,
    liveRows,
    importedRows,
    rows: importedRows + liveRows,
    rowsByMonth: months,
    firstAt: starts.length ? iso(Math.min(...starts)) : null,
    lastAt: ends.length ? iso(Math.max(...ends)) : null,
    ...present({
      unattributedChatGPTSince:
        unattributed > 0 && first !== null ? iso(first) : undefined,
    }),
  };
};

export const readStatus = (
  db: DatabaseSync,
  source: string,
  timeZone: string,
  isEnded = false,
  spans = recordingSpans(db, source)
): HistoryStatus => {
  const progress = progressOf(db, source);
  const totals = sourceTotals(db, source, spans);
  const importedTo = progress?.covered_to ?? checkpointOf(progress)?.to;
  const through = Math.max(importedTo ?? 0, ...spans.map((span) => span.to));
  const isUnfinished =
    isEnded &&
    (progress?.covered_to ?? null) === null &&
    checkpointOf(progress) !== null;
  return {
    configured: true,
    timezone: timeZone,
    ...totals,
    lastImportAt: timestamp(progress?.synced),
    lastError: progress?.error ?? null,
    ...present({
      endedAt: isEnded && through > 0 ? iso(through) : undefined,
      unfinished: isUnfinished ? true : undefined,
    }),
  };
};

/** Complete spans of event time from finished imports and the committed part of a running import. */
export const readCoverage = (
  db: DatabaseSync,
  source: string,
  spans = recordingSpans(db, source)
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
  const merged: Interval[] = [];
  for (const span of [completed, committed, ...spans]
    .filter((item): item is Interval => item !== null && item.to >= item.from)
    .toSorted((a, b) => a.from - b.from)) {
    const previous = merged.at(-1);
    if (previous && previous.to >= span.from) {
      merged.pop();
      merged.push({ from: previous.from, to: Math.max(previous.to, span.to) });
    } else {
      merged.push(span);
    }
  }
  return merged;
};
