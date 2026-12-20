import { Clock, Effect, Schema } from "effect";
import { call } from "iii-effect";

import { Id, within } from "./contracts.ts";
import type { Coverage, Item, Window } from "./contracts.ts";
import { pages } from "./pages.ts";
import { observers, pending, questions, sessions } from "./stock.ts";

const limit = 25;
const options = { timeout: "2 seconds" } as const;

// Stock keeps expired blocking cards answerable. Give both states a
// separate cursor without fetching settled answers or increasing call count.
const answerable = (state: "open" | "expired") =>
  pages(
    "questions",
    (input) =>
      call(questions, { ...input, state }, options).pipe(
        Effect.map((page) => ({ rows: page.entries, next: page.cursor }))
      ),
    2
  );

const asks = Effect.all([answerable("open"), answerable("expired")], {
  concurrency: 2,
}).pipe(
  Effect.map(([open, expired]) => {
    const coverage: Coverage = {
      source: "questions",
      status:
        open.coverage.status === "unknown" &&
        expired.coverage.status === "unknown"
          ? "unknown"
          : "partial",
      reason:
        open.coverage.reason === "snapshot_only"
          ? expired.coverage.reason
          : open.coverage.reason,
    };
    return { coverage, rows: [...open.rows, ...expired.rows] };
  })
);

const child = Schema.decodeUnknownOption(
  Schema.Struct({ report: Schema.Literal("all"), session_id: Id })
);

const reports = (session_id: string, window: Window, now: number) =>
  call(observers, { session_id }, options).pipe(
    Effect.map(({ observers: bindings }) => {
      const items: Item[] = [];
      for (const row of bindings.rows) {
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
      return { items, limited: bindings.limited };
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
    const [recent, approvals, cards] = yield* Effect.all(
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
        asks,
      ],
      { concurrency: 3 }
    );
    const items: Item[] = [];
    for (const {
      approved,
      pending_at: at,
      session_id,
      turn_id,
      function_call_id,
    } of approvals.rows) {
      if (approved !== true && within(window, at)) {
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
    } of cards.rows) {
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
    let limited = false;
    for (const result of results) {
      if (result._tag === "Success") {
        limited ||= result.success.limited;
        items.push(...result.success.items);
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
      cards.coverage,
    ];
    if (limited) {
      coverage.push({
        source: "children",
        status: "partial",
        reason: "row_limit",
      });
    } else if (failed > 0) {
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
