// What waits on the person now, from iii's own index: questions, permissions and held calls.
import { Effect } from "effect";
import { call } from "iii-effect";

import type { Contribution, Item, Window } from "./contracts.ts";
import { needsYou } from "./stock.ts";

/** Everything that began to wait before the window ended and still does, however old. */
export const waiting = (window: Window) =>
  call(needsYou, {}, { timeout: "3 seconds" }).pipe(
    Effect.map(({ items: { rows, limited } }): Contribution => ({
      items: rows
        .filter((row) => row.since_ms < window.to)
        .map((row): Item => ({
          source: "waiting",
          id: `waiting/${row.id}`,
          at: row.since_ms,
          kind: "waiting",
          outcome: "waiting",
          waiting_on: "person",
          waiting_for: row.kind,
          agent: row.harness,
          ...(row.title !== undefined && { title: row.title.slice(0, 200) }),
          evidence: {
            function_id: "harness::needs-you::list",
            session_id: row.root_session_id,
          },
        })),
      coverage: {
        source: "waiting",
        status: "partial",
        reason: limited ? "row_limit" : "snapshot_only",
      },
    })),
    Effect.orElseSucceed((): Contribution => ({
      items: [],
      coverage: { source: "waiting", status: "unknown", reason: "unavailable" },
    }))
  );
