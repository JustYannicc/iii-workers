import assert from "node:assert/strict";

import { test } from "vitest";

import { InvalidWindow, list } from "../src/contracts.ts";
import * as stock from "../src/stock.ts";
import {
  sources,
  session,
  approval,
  report,
  question,
  pull,
  merged,
  iso,
  run,
  read,
} from "./stand-ins.ts";

test("uses only the seven audited stock functions and produces stable content-free evidence", async () => {
  assert.equal(list.readOnly, true);
  assert.deepEqual(
    Object.values(stock)
      .filter((spec) => spec.readOnly === true)
      .map((spec) => spec.id)
      .toSorted(),
    sources
  );
  const first = await read();
  const second = await read();
  assert.deepEqual([...new Set(first.calls)].toSorted(), sources);
  assert.deepEqual(
    first.items.map((item) => item.id),
    second.items.map((item) => item.id)
  );
  assert.equal(new Set(first.items.map((item) => item.id)).size, 9);
  assert.deepEqual(
    first.items.map((item) => [
      item.kind,
      item.at,
      item.outcome,
      item.waiting_on,
    ]),
    [
      ["session", 1000, "finished", undefined],
      ["approval", 2000, "waiting", "person"],
      ["question", 3000, "waiting", "person"],
      ["child_report", 4000, "waiting", "agent"],
      ["opened", 5000, "opened", undefined],
      ["checks", 6000, "waiting", "checks"],
      ["merged", 7000, "merged", undefined],
      ["checks", 8000, "failed", undefined],
      ["session", 9000, "failed", undefined],
    ]
  );
  assert.deepEqual(first.items[1]?.evidence, {
    function_id: "approval::list-pending",
    session_id: "two",
    turn_id: "turn",
    function_call_id: "call",
  });
  assert.equal(first.items[3]?.evidence.child_session_id, "child");
  assert.deepEqual(first.items[6]?.evidence, {
    function_id: "github::pr::view",
    author: "bot",
    url: "https://github.com/sample/project/pull/2",
  });
  assert.deepEqual(
    first.coverage.map((row) => [row.source, row.status, row.reason]),
    [
      ["sessions", "partial", "snapshot_only"],
      ["approvals", "partial", "snapshot_only"],
      ["questions", "partial", "snapshot_only"],
      ["children", "partial", "snapshot_only"],
      ["github", "partial", "search_limited"],
      ["t3", "unknown", "not_connected"],
    ]
  );
});

test.each([999, 1000, 3_601_001])(
  "rejects end %i before any source call",
  async (to) => {
    const { result, calls } = await run({}, { from: 1000, to });
    assert.equal(result._tag, "Failure");
    assert.ok(result.failure instanceof InvalidWindow);
    assert.deepEqual(calls, []);
  }
);
test("accepts the exact maximum", async () => {
  const { result } = await run({}, { from: 1000, to: 3_601_000 });
  assert.equal(result._tag, "Success");
});

test("filters by each evidence time, excludes the upper bound and other authors", async () => {
  const { items, calls } = await read({
    "session::list": () => ({ sessions: [{ ...session, updated_at: 10_000 }] }),
    "approval::list-pending": () => ({
      pending: [{ ...approval, pending_at: 999 }],
    }),
    "harness::ask::list": () => ({
      entries: [{ ...question, asked_at: 10_000 }],
    }),
    "github::pr::list": () => ({
      value: [{ ...pull, author: { login: "another" } }, merged],
    }),
    "github::pr::view": () => ({ value: { ...merged, mergedAt: iso(10_000) } }),
  });
  assert.deepEqual(items, []);
  assert.ok(!calls.includes("github::pr::checks"));
});

test("only unfired child reports for all outcomes are waits and stopped sessions did not finish", async () => {
  const { items } = await read({
    "session::list": () => ({
      sessions: [{ ...session, status_reason: "stopped" }],
    }),
    "harness::observers::list": () => ({
      observers: [
        { ...report, fires: 1 },
        { ...report, args: { ...report.args, report: "failures" } },
        { ...report, expires_at: 1 },
        { ...report, function_id: "harness::on-timer" },
        { ...report, target: "another" },
        { ...report, once: false },
      ],
    }),
  });
  assert.equal(items[0]?.outcome, "stopped");
  assert.ok(!items.some((item) => item.waiting_on === "agent"));
});

test.each([
  ["session::list", "sessions"],
  ["approval::list-pending", "approvals"],
  ["harness::ask::list", "questions"],
  ["harness::observers::list", "children"],
  ["github::pr::list", "github"],
] as const)(
  "isolates %s failure and preserves unrelated evidence",
  async (id, source) => {
    const { coverage, items } = await read({ [id]: () => {} });
    assert.deepEqual(
      coverage.find((row) => row.source === source),
      { source, status: "unknown", reason: "unavailable" }
    );
    assert.ok(items.length > 0);
  }
);
test.each(["github::pr::checks", "github::pr::view"])(
  "preserves openings when %s fails",
  async (id) => {
    const { coverage, items } = await read({ [id]: () => {} });
    assert.deepEqual(
      coverage.find((row) => row.source === "github"),
      { source: "github", status: "partial", reason: "missing_details" }
    );
    assert.ok(items.some((row) => row.kind === "opened"));
  }
);

test.each([
  ["unavailable", undefined],
  ["invalid_page", { pending: [] }],
  ["invalid_page", { pending: [approval], next_cursor: "more" }],
  ["snapshot_only", { pending: [{ ...approval, function_call_id: "second" }] }],
] as const)(
  "follows cursors and retains earlier evidence with %s coverage",
  async (reason, next) => {
    const { coverage, items, calls } = await read({
      "approval::list-pending": (input) => {
        if (input.cursor !== undefined) {
          assert.equal(input.cursor, "more");
          return next;
        }
        return { pending: [approval], next_cursor: "more" };
      },
    });
    assert.equal(
      calls.filter((id) => id === "approval::list-pending").length,
      2
    );
    assert.equal(
      items.filter((row) => row.source === "approvals").length,
      reason === "snapshot_only" ? 2 : 1
    );
    assert.deepEqual(
      coverage.find((row) => row.source === "approvals"),
      { source: "approvals", status: "partial", reason }
    );
  }
);

test("caps pagination and skips GitHub entirely without an agent scope", async () => {
  let count = 0;
  const { coverage, calls } = await read(
    {
      "harness::ask::list": () => {
        count += 1;
        return { entries: [question], cursor: String(count) };
      },
    },
    false
  );
  assert.equal(count, 4);
  assert.equal(
    coverage.find((row) => row.source === "questions")?.reason,
    "page_limit"
  );
  assert.deepEqual(
    coverage.find((row) => row.source === "github"),
    { source: "github", status: "unknown", reason: "not_configured" }
  );
  assert.ok(!calls.some((id) => id.startsWith("github::")));
});

test("reports a full GitHub result page and a truncated set of observer owners", async () => {
  const { coverage, calls } = await read({
    "github::pr::list": () => ({
      value: Array.from({ length: 10 }, (_, i) => ({ ...pull, number: i + 1 })),
    }),
    "session::list": ({ cursor }) =>
      cursor === undefined
        ? {
            sessions: Array.from({ length: 25 }, (_, i) => ({
              ...session,
              session_id: `s_${i}`,
            })),
            next_cursor: "more",
          }
        : { sessions: [session] },
  });
  assert.equal(
    calls.filter((id) => id === "harness::observers::list").length,
    25
  );
  assert.deepEqual(
    coverage.find((row) => row.source === "children"),
    { source: "children", status: "partial", reason: "session_limit" }
  );
  assert.deepEqual(
    coverage.find((row) => row.source === "github"),
    { source: "github", status: "partial", reason: "page_limit" }
  );
});

test("malformed source data stays out of the answer and wide event", async () => {
  const { coverage, items } = await read({
    "approval::list-pending": () => ({
      pending: [{ ...approval, session_id: "omitted text" }],
    }),
    "github::pr::checks": () => ({
      value: [{ bucket: "pending", startedAt: null, completedAt: null }],
    }),
  });
  assert.equal(
    coverage.find((row) => row.source === "approvals")?.status,
    "unknown"
  );
  assert.equal(
    coverage.find((row) => row.source === "github")?.reason,
    "missing_details"
  );
  assert.ok(
    !items.some((item) => item.kind === "approval" || item.kind === "checks")
  );
});
