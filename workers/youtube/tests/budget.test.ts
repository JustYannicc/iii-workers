// The day's budget, on connect's stand-in and the test layer's state: each request is counted
// before it is sent, nothing goes out past the setting, searches count apart from units, a new
// Pacific day starts from nothing, and copies counting at once lose no count. Each test runs its
// calls in one run: the test layer's state lives as long as the run.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { stateGet, stateSet } from "iii-effect/state";
import { test } from "vitest";
import { ServiceFailed } from "watching/backend";

import { apiDay, BUDGET_SCOPE } from "../src/budget.ts";
import { QuotaBudgetSpent, rate, search, watching } from "../src/contracts.ts";
import { ok, page, standIn, success, video } from "./fixtures.ts";

const spentToday = call(stateGet, { key: "today", scope: BUDGET_SCOPE });

test("a call past daily_units is refused before it is sent, and the layer hears quota_budget_spent", async () => {
  // Two units: the channel check and one page of subscriptions.
  const { checks, run, sent } = standIn(ok(page([])), { daily_units: 2 });
  const { first, second, stored } = success(
    await run(
      Effect.gen(function* twice() {
        const answered = yield* Effect.result(call(watching.subscriptions, {}));
        const refusedAfter = yield* Effect.flip(
          call(watching.subscriptions, {})
        );
        return {
          first: answered,
          second: refusedAfter,
          stored: yield* spentToday,
        };
      })
    )
  );
  assert.equal(first._tag, "Success");
  assert.ok(second instanceof ServiceFailed);
  assert.equal(second.code, "quota_budget_spent");
  // The second call stopped before its channel check.
  assert.equal(checks.length, 1);
  assert.equal(sent.length, 1);
  assert.deepEqual(stored, {
    day: apiDay(Date.now()),
    looked: 0,
    searches: 0,
    units: 2,
  });
});

test("a change is 50 units: one that would go past the budget is refused whole", async () => {
  const { approvals, run, sent } = standIn(
    ok(page([{ id: "v1", snippet: { title: "Mine" } }])),
    { daily_units: 49 }
  );
  const rating = { id: "v1", rating: "like" as const, title: "Mine" };
  approvals.allow(rate, rating, "s_1");
  const refused = success(
    await run(
      Effect.flip(
        call(rate, rating, { metadata: { __harness_session: "s_1" } })
      )
    )
  );
  assert.ok(refused instanceof QuotaBudgetSpent);
  assert.equal(refused.kind, "units");
  assert.equal(refused.budget, 49);
  // The approved rating reads the video's title (1 unit); the rating itself is never sent.
  assert.deepEqual(
    sent.map(({ method, path }) => `${method} ${path}`),
    ["GET /youtube/v3/videos"]
  );
});

test("each page of a search counts against daily_searches, apart from units", async () => {
  const { run, sent } = standIn(
    (request) =>
      request.path.endsWith("/search")
        ? ok(page([{ id: { kind: "youtube#video", videoId: "v1" } }], "next"))
        : ok(page([video("v1")])),
    { daily_searches: 1 }
  );
  const { refused, stored } = success(
    await run(
      Effect.gen(function* twice() {
        const first = yield* call(search, { query: "lofi" });
        const second = yield* Effect.flip(
          call(search, { cursor: first.next_cursor ?? "", query: "lofi" })
        );
        return { refused: second, stored: yield* spentToday };
      })
    )
  );
  assert.ok(refused instanceof QuotaBudgetSpent);
  assert.equal(refused.kind, "searches");
  assert.equal(sent.filter(({ path }) => path.endsWith("/search")).length, 1);
  // The search, and one unit for its videos' details.
  assert.deepEqual(stored, {
    day: apiDay(Date.now()),
    looked: 0,
    searches: 1,
    units: 1,
  });
});

test("a new day in Pacific time starts from nothing", async () => {
  const { run } = standIn(ok(page([])), { daily_units: 2 });
  const stored = success(
    await run(
      Effect.gen(function* nextDay() {
        yield* call(stateSet, {
          key: "today",
          scope: BUDGET_SCOPE,
          value: { day: "2000-01-01", searches: 100, units: 2 },
        });
        yield* call(watching.subscriptions, {});
        return yield* spentToday;
      })
    )
  );
  assert.deepEqual(stored, {
    day: apiDay(Date.now()),
    looked: 0,
    searches: 0,
    units: 2,
  });
});

test("calls counting at once lose no count and go past the budget by none", async () => {
  // Each call is two units (the channel check and a page): six want twelve of ten.
  const { run } = standIn(ok(page([])), { daily_units: 10 });
  const { results, stored } = success(
    await run(
      Effect.gen(function* atOnce() {
        const all = yield* Effect.all(
          Array.from({ length: 6 }, () =>
            Effect.result(call(watching.subscriptions, {}))
          ),
          { concurrency: "unbounded" }
        );
        return { results: all, stored: yield* spentToday };
      })
    )
  );
  // Interleaved, a call may count its first unit and be refused its second: whatever the
  // order, every unit is counted once and none past the budget.
  const done = results.filter((each) => each._tag === "Success").length;
  assert.ok(done >= 4 && done <= 5, `${done} calls answered`);
  assert.ok(results.some((each) => each._tag === "Failure"));
  assert.deepEqual(stored, {
    day: apiDay(Date.now()),
    looked: 0,
    searches: 0,
    units: 10,
  });
});

test("the API's day is Pacific time", () => {
  // 07:59 UTC is still the day before in Los Angeles; 08:00 UTC in winter is midnight there.
  assert.equal(apiDay(Date.parse("2026-12-12T07:59:00Z")), "2026-12-11");
  assert.equal(apiDay(Date.parse("2026-12-12T08:00:00Z")), "2026-12-12");
});
