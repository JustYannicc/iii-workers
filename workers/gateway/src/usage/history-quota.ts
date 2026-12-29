import { Effect } from "effect";

import { HistoryReadFailure } from "../history-contract.ts";
import type { HistoryQuotaResult } from "./history-db.ts";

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
  store: (
    command: "pruneToSize",
    targetBytes: number,
    maxBytes: number,
    fetched: readonly string[]
  ) => Effect.Effect<HistoryQuotaResult, HistoryReadFailure>,
  targetBytes: number,
  maxBytes: number,
  fetched: readonly string[],
  summary: HistoryQuotaSummary
) =>
  Effect.gen(function* prune() {
    const result = yield* store("pruneToSize", targetBytes, maxBytes, fetched);
    recordPrune(summary, result);
    if (result.unfinished !== undefined) {
      return yield* new HistoryReadFailure({ message: result.unfinished });
    }
    return result;
  });

/** Sees to it that the file fits before and after a page: `targetBytes` now, `maxBytes` at most. */
export type MakeRoom = (
  targetBytes: number,
  maxBytes: number
) => Effect.Effect<unknown, HistoryReadFailure>;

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
