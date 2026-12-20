import { Effect } from "effect";

import type { Coverage } from "./contracts.ts";

interface Page<A> {
  rows: readonly A[];
  next: string | undefined;
}

interface Collected<A> {
  rows: A[];
  coverage: Coverage;
}

export const pages = <A, E, R>(
  source: Coverage["source"],
  fetchPage: (input: {
    limit: number;
    cursor?: string;
  }) => Effect.Effect<Page<A>, E, R>,
  pageCount: 2 | 4 = 4
) =>
  Effect.gen(function* collect() {
    const limit = 100 / pageCount;
    const rows: A[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    const finish = (reason: Coverage["reason"]): Collected<A> => ({
      rows,
      coverage: {
        source,
        status:
          rows.length === 0 && reason !== "snapshot_only"
            ? "unknown"
            : "partial",
        reason,
      },
    });
    for (let page = 0; page < pageCount; page += 1) {
      const result = yield* Effect.result(
        fetchPage(cursor === undefined ? { limit } : { limit, cursor })
      );
      if (result._tag === "Failure") {
        return finish("unavailable");
      }
      const current: Page<A> = result.success;
      if (
        current.rows.length > limit ||
        (current.rows.length === 0 &&
          (current.next !== undefined || cursor !== undefined))
      ) {
        return finish("invalid_page");
      }
      rows.push(...current.rows);
      cursor = current.next;
      if (cursor === undefined) {
        return finish("snapshot_only");
      }
      if (seen.has(cursor)) {
        return finish("invalid_page");
      }
      seen.add(cursor);
    }
    return finish("page_limit");
  });
