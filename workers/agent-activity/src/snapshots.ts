import { Clock, Effect, Schema } from "effect";
import { call } from "iii-effect";

import { Id, within } from "./contracts.ts";
import type { Coverage, Item, Window } from "./contracts.ts";
import { observers, pending, questions, sessions } from "./stock.ts";

const limit = 25;
const options = { timeout: "2 seconds" } as const;

interface Page<A> {
  rows: readonly A[];
  next: string | undefined;
}

interface Collected<A> {
  rows: A[];
  coverage: Coverage;
}

const pages = <A, E, R>(
  source: Coverage["source"],
  fetchPage: (input: {
    limit: number;
    cursor?: string;
  }) => Effect.Effect<Page<A>, E, R>
) =>
  Effect.gen(function* collect() {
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
    for (let page = 0; page < 4; page += 1) {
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

const child = Schema.decodeUnknownOption(
  Schema.Struct({ report: Schema.Literal("all"), session_id: Id })
);

const reports = (session_id: string, window: Window, now: number) =>
  call(observers, { session_id }, options).pipe(
    Effect.map(({ observers: bindings }) => {
      const items: Item[] = [];
      for (const row of bindings) {
        if (
          row.function_id !== "harness::child-report" ||
          row.target !== undefined ||
          !row.once ||
          row.fires !== 0 ||
          (row.expires_at !== undefined && row.expires_at <= now) ||
          !within(window, row.created_at)
        ) {
          continue;
        }
        const args = child(row.args);
        if (args._tag === "Some") {
          items.push({
            id: `child/${session_id}/${row.observer_id}`,
            source: "children",
            at: row.created_at,
            kind: "child_report",
            outcome: "waiting",
            waiting_on: "agent",
            evidence: {
              function_id: "harness::observers::list",
              session_id,
              observer_id: row.observer_id,
              child_session_id: args.value.session_id,
            },
          });
        }
      }
      return items;
    }),
    Effect.result
  );

const sessionOutcome = (
  status: "done" | "working" | "error" | "idle",
  reason: string | undefined
): Item["outcome"] => {
  if (status === "done") {
    if (reason === "stopped") {
      return "stopped";
    }
    return reason === undefined ? "finished" : "unknown";
  }
  if (status === "error") {
    return "failed";
  }
  return status === "working" ? "running" : "unknown";
};

// harness::status can repair session state. Only inspect the projected
// session status and explicit child reports, never infer a wait from ancestry.
export const snapshot = (window: Window) =>
  Effect.gen(function* collectSnapshots() {
    const [recent, approvals, asks] = yield* Effect.all(
      [
        pages("sessions", (input) =>
          call(sessions, { ...input, order: "updated_desc" }, options).pipe(
            Effect.map((page) => ({
              rows: page.sessions,
              next: page.next_cursor,
            }))
          )
        ),
        pages("approvals", (input) =>
          call(pending, input, options).pipe(
            Effect.map((page) => ({
              rows: page.pending,
              next: page.next_cursor,
            }))
          )
        ),
        pages("questions", (input) =>
          call(questions, { ...input, state: "open" }, options).pipe(
            Effect.map((page) => ({ rows: page.entries, next: page.cursor }))
          )
        ),
      ],
      { concurrency: 3 }
    );
    const items: Item[] = [];
    for (const {
      pending_at: at,
      session_id,
      turn_id,
      function_call_id,
    } of approvals.rows) {
      if (within(window, at)) {
        items.push({
          source: "approvals",
          id: `approval/${session_id}/${turn_id}/${function_call_id}`,
          at,
          kind: "approval",
          outcome: "waiting",
          waiting_on: "person",
          evidence: {
            function_id: "approval::list-pending",
            session_id,
            turn_id,
            function_call_id,
          },
        });
      }
    }
    for (const {
      asked_at: at,
      session_id,
      turn_id,
      question_id,
    } of asks.rows) {
      if (within(window, at)) {
        items.push({
          source: "questions",
          id: `question/${session_id}/${question_id}`,
          at,
          kind: "question",
          outcome: "waiting",
          waiting_on: "person",
          evidence: {
            function_id: "harness::ask::list",
            session_id,
            turn_id,
            question_id,
          },
        });
      }
    }
    const owners = recent.rows.filter((row) => row.updated_at >= window.from);
    const now = yield* Clock.currentTimeMillis;
    const results = yield* Effect.forEach(
      owners.slice(0, limit),
      (row) => reports(row.session_id, window, now),
      { concurrency: 5 }
    );
    for (const result of results) {
      if (result._tag === "Success") {
        items.push(...result.success);
      }
    }
    const waiting = new Set(items.map((item) => item.evidence.session_id));
    for (const {
      updated_at: at,
      session_id,
      status,
      status_reason,
    } of owners) {
      if (!within(window, at) || status === "idle") {
        continue;
      }
      const outcome = sessionOutcome(status, status_reason);
      if (
        waiting.has(session_id) &&
        outcome !== "failed" &&
        outcome !== "stopped"
      ) {
        continue;
      }
      items.push({
        source: "sessions",
        id: `session/${session_id}/${at}`,
        at,
        kind: "session",
        outcome,
        evidence: { function_id: "session::list", session_id },
      });
    }
    const failed = results.filter((result) => result._tag === "Failure").length;
    const children: Coverage = {
      source: "children",
      status: recent.coverage.status,
      reason: recent.coverage.reason,
    };
    const coverage: Coverage[] = [
      recent.coverage,
      approvals.coverage,
      asks.coverage,
    ];
    if (failed > 0) {
      coverage.push({
        source: "children",
        status: failed === results.length ? "unknown" : "partial",
        reason: "unavailable",
      });
    } else {
      coverage.push(
        owners.length > limit
          ? { source: "children", status: "partial", reason: "session_limit" }
          : children
      );
    }
    return { items, coverage };
  });
