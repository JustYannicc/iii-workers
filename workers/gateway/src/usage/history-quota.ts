import { Effect } from "effect";

import type { HistoryQuotaResult } from "./history-db.ts";
import type { HistoryStoreExecute } from "./history-store.ts";

export interface HistoryQuotaSummary {
  bytesAfter: number;
  bytesBefore: number;
  rowsPruned: number;
}

export const newHistoryQuotaSummary = (): HistoryQuotaSummary => ({
  bytesAfter: 0,
  bytesBefore: 0,
  rowsPruned: 0,
});

const recordPrune = (
  summary: HistoryQuotaSummary,
  result: HistoryQuotaResult
) => {
  if (result.rowsPruned > 0) {
    summary.bytesBefore = result.bytesBefore;
    summary.rowsPruned += result.rowsPruned;
  }
  summary.bytesAfter = result.bytesAfter;
};

export const pruneHistoryToSize = (
  store: HistoryStoreExecute,
  targetBytes: number,
  maxBytes: number,
  summary: HistoryQuotaSummary
) =>
  store("pruneToSize", targetBytes, maxBytes).pipe(
    Effect.tap((result) =>
      Effect.sync(() => {
        recordPrune(summary, result);
      })
    )
  );

export const sayHistoryQuotaPrune = (summary: HistoryQuotaSummary) =>
  summary.rowsPruned === 0
    ? Effect.void
    : Effect.logWarning(
        `The gateway history file exceeded historyMaxFileBytes and pruned ${summary.rowsPruned} oldest rows.`
      ).pipe(
        Effect.annotateLogs({
          code: "history_file_quota_pruned",
          bytesBefore: summary.bytesBefore,
          bytesAfter: summary.bytesAfter,
          rowsPruned: summary.rowsPruned,
        })
      );
