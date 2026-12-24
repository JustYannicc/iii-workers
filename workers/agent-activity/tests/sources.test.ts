import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { call, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { list } from "../src/contracts.ts";
import { listLive } from "../src/list.ts";
import { settings } from "../src/settings.ts";
import {
  approval,
  iso,
  question,
  read,
  report,
  session,
  sources,
} from "./stand-ins.ts";

test("an approved call awaiting resume leaves the session outcome visible", async () => {
  const { items } = await read({
    "approval::list-pending": () => ({
      pending: [
        { ...approval, approved: true, session_id: session.session_id },
        { ...approval, approved: false },
      ],
    }),
  });
  assert.deepEqual(
    items
      .filter((item) => item.evidence.session_id === session.session_id)
      .map((item) => item.outcome),
    ["finished"]
  );
  assert.deepEqual(
    items
      .filter((item) => item.kind === "approval")
      .map((item) => item.evidence.session_id),
    [approval.session_id]
  );
});

test("expired blocking cards still need an answer alongside open questions", async () => {
  const { items } = await read({
    "harness::ask::list": ({ state }) => ({
      entries:
        state === "expired"
          ? [
              {
                ...question,
                state: "expired",
                question_id: "blocking",
                session_id: session.session_id,
              },
            ]
          : [question],
    }),
  });
  assert.deepEqual(
    items
      .filter((item) => item.kind === "question")
      .map((item) => [item.evidence.question_id, item.waiting_on]),
    [
      ["blocking", "person"],
      ["question", "person"],
    ]
  );
  assert.ok(
    !items.some(
      (item) =>
        item.kind === "session" &&
        item.evidence.session_id === session.session_id
    )
  );
});

test("a session status iii added since is an unknown outcome and costs no other session", async () => {
  const { items, coverage } = await read({
    "session::list": () => ({
      sessions: [
        { ...session, session_id: "newer", status: "paused" },
        { ...session, session_id: "older" },
      ],
    }),
  });
  const outcomes = new Map(
    items
      .filter((item) => item.kind === "session")
      .map((item) => [item.evidence.session_id, item.outcome])
  );
  assert.equal(outcomes.get("newer"), "unknown");
  assert.equal(outcomes.get("older"), "finished");
  assert.equal(
    coverage.find((row) => row.source === "sessions")?.reason,
    "snapshot_only"
  );
});

test("a failed expiry query keeps open cards and marks coverage partial", async () => {
  const { items, coverage } = await read({
    "harness::ask::list": ({ state }) =>
      state === "expired" ? undefined : { entries: [question] },
  });
  assert.ok(
    items.some((item) => item.evidence.question_id === question.question_id)
  );
  assert.deepEqual(
    coverage.find((row) => row.source === "questions"),
    { source: "questions", status: "partial", reason: "unavailable" }
  );
});

const check = { bucket: "pending", startedAt: iso(2000), completedAt: null };

test("simultaneous checks are counted per pull, bucket and time", async () => {
  const { items } = await read({
    "github::pr::checks": () => ({
      value: [
        { ...check, name: "build" },
        { ...check, name: "test" },
        { ...check, startedAt: iso(2001) },
      ],
    }),
  });
  assert.deepEqual(
    items
      .filter((item) => item.kind === "checks")
      .map((item) => [item.at, item.check_count]),
    [
      [2000, 2],
      [2001, 1],
    ]
  );
});

test("one oversized check or observer response cannot crowd out the other sources", async () => {
  const { items, coverage } = await read({
    "github::pr::checks": () => ({
      value: Array.from({ length: 1002 }, (_, i) => ({
        ...check,
        startedAt: iso(2000 + i),
      })),
    }),
    "harness::observers::list": ({ session_id }) => ({
      observers:
        session_id === "four"
          ? Array.from({ length: 1002 }, (_, i) => ({
              ...report,
              observer_id: `cr_${i}`,
            }))
          : [],
    }),
  });
  for (const source of ["github", "children"]) {
    assert.deepEqual(
      coverage.find((row) => row.source === source),
      { source, status: "partial", reason: "row_limit" }
    );
  }
  assert.equal(items.filter((item) => item.kind === "checks").length, 100);
  assert.equal(
    items.filter((item) => item.kind === "child_report").length,
    100
  );
  assert.ok(items.some((item) => item.kind === "approval"));
});

test("a cold worker refuses before querying any source with the default window", async () => {
  const calls: string[] = [];
  const worker = serve(listLive).pipe(
    Layer.provide(settings.layer),
    Layer.provideMerge(
      testLayer({
        name: "agent-activity",
        intercept: ({ functionId }, proceed) => {
          calls.push(functionId);
          if (functionId === "configuration::ensure") {
            return Effect.succeed({ action: "preserved" });
          }
          if (functionId === "configuration::get") {
            return Effect.never;
          }
          return proceed;
        },
      })
    )
  );
  const result = await Effect.runPromise(
    Effect.result(call(list, { from: 0, to: 86_400_000 })).pipe(
      Effect.provide(worker)
    )
  );
  assert.deepEqual(
    calls.filter((id) => sources.includes(id)),
    []
  );
  assert.equal(result._tag, "Failure");
  assert.equal(result.failure._tag, "SettingsNotReady");
});
