import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import { ClaudeWeeksView } from "health-contract/claude-weeks";
import { call, eventText, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { claudeWeeksLive } from "../src/claude-weeks-source.ts";
import { weekReport } from "../src/claude-weeks-view.ts";
import { hasClaudeWeek, lacksClaudeWeek } from "../src/claude-weeks.ts";
import { claudeWeeks } from "../src/contracts.ts";
import { minute, route, sample, start } from "./claude-data.ts";

const sonnet = "claude-sonnet-4-6";
const opus = "claude-opus-4-6";
const haiku = "claude-haiku-5-5";
const empty = 10_000;
const reset = start + 7 * 24 * 60 * minute;
const partial = (account: string, model = sonnet) =>
  route(start, [0, 0, empty, 0], account, model);

test("a slot counts once per blocked family and reset, independent of model order or labels", () => {
  const a = partial("private-a");
  const b = partial("private-b");
  const later = {
    ...b,
    windows: b.windows.map((w) =>
      w.claudeWindow === "seven_day_opus"
        ? { ...w, resetAt: reset - minute }
        : w
    ),
  };
  const rows = [a, partial("private-a", opus), later, partial("private-c")];
  const report = weekReport(sample(start, rows), start);
  assert.deepEqual(report, {
    expiresAt: start + 2 * minute,
    incomplete: false,
    groups: [{ accounts: 3, blocked: "opus", alternative: "sonnet" }],
    resets: [
      { accounts: 1, family: "opus", at: reset - minute },
      { accounts: 2, family: "opus", at: reset },
    ],
  });
  assert.deepEqual(weekReport(sample(start, rows.toReversed()), start), report);
  assert.doesNotMatch(
    JSON.stringify(report),
    /private|bucket|claude-|remaining|streams/u
  );
});

// Three things: a week, no week, and nobody knows.
test("a seat without a week is neither an ordinary account nor an unread one", () => {
  const ordinary = partial("a");
  const only = (...names: readonly string[]) => ({
    ...ordinary,
    windows: ordinary.windows.filter((w) =>
      names.includes(w.claudeWindow ?? "")
    ),
  });
  const kinds = (row: typeof ordinary) => [
    hasClaudeWeek(row),
    lacksClaudeWeek(row),
  ];
  const seat = only("five_hour", "seven_day_opus");
  assert.deepEqual(kinds(ordinary), [true, false]);
  assert.deepEqual(kinds(seat), [false, true]);
  // It rests after a refusal and is still the same kind of seat.
  assert.deepEqual(kinds({ ...seat, healthy: false }), [false, true]);
  for (const unknown of [
    only("five_hour"),
    only("seven_day_opus"),
    only(),
    { ...seat, connected: false },
  ]) {
    assert.equal(lacksClaudeWeek(unknown), false);
  }
});

test("the spent week of a seat without a common one is shown, not missing", () => {
  const row = partial("a");
  const seat = {
    ...row,
    windows: row.windows.filter((w) => w.claudeWindow !== "seven_day"),
  };
  assert.deepEqual(weekReport(sample(start, [seat]), start), {
    expiresAt: start + 2 * minute,
    incomplete: false,
    groups: [{ accounts: 1, blocked: "opus", alternative: "sonnet" }],
    resets: [{ accounts: 1, family: "opus", at: reset }],
  });
});

// A pool that turned incomplete for a minute would show that somebody has
// just started.
test("a session dated up to a minute late changes nothing on the page", () => {
  const session = 5 * 60 * minute;
  const report = (late: number) => {
    const account = partial("a");
    return weekReport(
      sample(start, [
        {
          ...account,
          windows: account.windows.map((w) =>
            w.claudeWindow === "five_hour"
              ? { ...w, resetAt: start + session + late }
              : w
          ),
        },
        partial("b"),
      ]),
      start
    );
  };
  const onTime = report(0);
  assert.equal(onTime?.incomplete, false);
  for (const late of [1, 30_000, 60_000]) {
    assert.deepEqual(report(late), onTime);
  }
  assert.equal(report(66_000)?.incomplete, true);
});

test("weekly-only Claude history reports its week while a missing week stays incomplete", () => {
  const full = partial("sessionless");
  const weeklyOnly = {
    ...full,
    windows: full.windows.filter(
      (window) => window.claudeWindow !== "five_hour"
    ),
  };
  const accepted = weekReport(sample(start, [weeklyOnly]), start);
  assert.equal(accepted?.incomplete, false);
  assert.deepEqual(accepted?.groups, [
    { accounts: 1, blocked: "opus", alternative: "sonnet" },
  ]);

  // With the week of a family beside it, this would be a seat without a common one.
  const sessionOnly = {
    ...full,
    windows: full.windows.filter(
      (window) => window.claudeWindow === "five_hour"
    ),
  };
  const missingWeek = weekReport(sample(start, [sessionOnly]), start);
  assert.equal(missingWeek?.incomplete, true);
  assert.deepEqual(missingWeek?.groups, []);
});

test("the reported minute groups distinct reset instants without limiting account counts to a sizing example", () => {
  const rows = Array.from({ length: 35 }, (_, index) => {
    const r = partial(String(index));
    return {
      ...r,
      windows: r.windows.map((w) =>
        w.claudeWindow === "seven_day_opus"
          ? { ...w, resetAt: reset - index }
          : w
      ),
    };
  });
  const report = weekReport(sample(start, rows), start);
  assert.ok(Schema.is(ClaudeWeeksView)(report));
  assert.deepEqual(report.resets, [
    { family: "opus", at: reset, accounts: 35 },
  ]);
});

test("both empty weeks need a third family, shared quota never qualifies", () => {
  const rows = [sonnet, opus, haiku].map((m) =>
    route(start, [0, 0, empty, empty], "a", m)
  );
  const report = weekReport(sample(start, rows), start);
  assert.deepEqual(report?.groups, [
    { accounts: 1, blocked: "both", alternative: "other" },
  ]);
  assert.equal(report?.resets.length, 2);
  assert.equal(
    weekReport(sample(start, rows.slice(0, 2)), start)?.groups[0]?.alternative,
    "none"
  );
  const shared = rows.map((r) => ({
    ...r,
    windows: r.windows.map((w) => ({ ...w, shared: true })),
  }));
  assert.equal(
    weekReport(sample(start, shared), start)?.groups[0]?.alternative,
    "shared"
  );
});

test("reset and freshness boundaries withhold old facts and never invent a reset", () => {
  const r = partial("a");
  const changed = (at: number | null) =>
    sample(start, [
      {
        ...r,
        windows: r.windows.map((w) =>
          w.claudeWindow === "seven_day_opus" ? { ...w, resetAt: at } : w
        ),
      },
    ]);
  assert.deepEqual(weekReport(changed(null), start)?.resets, [
    { accounts: 1, family: "opus", at: null },
  ]);
  assert.deepEqual(weekReport(changed(null), start)?.groups, [
    { accounts: 1, blocked: "opus", alternative: "sonnet" },
  ]);
  const boundary = start + minute;
  assert.equal(weekReport(changed(boundary), start)?.expiresAt, boundary);
  assert.equal(weekReport(changed(boundary), boundary)?.incomplete, true);
  assert.equal(weekReport(changed(reset), start + 2 * minute), undefined);
  assert.equal(
    weekReport({ ...changed(reset), regular: false }, start),
    undefined
  );
  assert.equal(
    weekReport(sample(start, [{ ...r, windows: [] }]), start)?.incomplete,
    true
  );
});

test.each(["browser:tab", "mcp-apps", "another", "", "gateway"])(
  "only Gateway may read weekly limits, keeping details off the event for %s",
  async (worker) => {
    const events: WideEvent[] = [];
    let reads = 0;
    const read = Effect.sync(() => {
      reads += 1;
      const at = Date.now();
      return sample(at, [route(at, [0, 0, 0, empty], "private-a", opus, at)]);
    });
    const layer = serve(claudeWeeksLive(read)).pipe(
      Layer.provideMerge(
        testLayer({
          name: "watch",
          caller: { worker },
          onEvent: (event) => {
            events.push(event);
          },
        })
      )
    );
    const result = await Effect.runPromise(
      call(claudeWeeks, {}).pipe(Effect.result, Effect.provide(layer))
    );
    if (result._tag === "Success") {
      assert.deepEqual(result.success.groups, [
        { accounts: 1, blocked: "sonnet", alternative: "opus" },
      ]);
    }
    assert.equal(reads, Number(worker === "gateway"));
    assert.equal(result._tag, worker === "gateway" ? "Success" : "Failure");
    assert.doesNotMatch(
      eventText(events),
      /groups|resets|expiresAt|private-a/u
    );
    assert.equal(claudeWeeks.observable, false);
  }
);

test.each([
  [0, 0, "fable", "other", 1],
  [empty, 0, "opus_fable", "sonnet", 2],
  [0, empty, "sonnet_fable", "opus", 2],
  [empty, empty, "all", "none", 3],
] as const)(
  "Fable exhaustion groups %i and %i as %s once per account",
  (opusUsed, sonnetUsed, blocked, alternative, count) => {
    const used = [0, 0, opusUsed, sonnetUsed, 0, 0, empty];
    const routes = [opus, sonnet, "claude-fable-5-2"].map((m) =>
      route(start, used, "a", m)
    );
    const report = weekReport(sample(start, routes), start);
    assert.ok(Schema.is(ClaudeWeeksView)(report));
    assert.deepEqual(report.groups, [{ accounts: 1, blocked, alternative }]);
    assert.equal(report.resets.length, count);
    assert.deepEqual(report.resets[0], {
      accounts: 1,
      family: "fable",
      at: reset,
    });
    assert.ok(
      !Schema.is(ClaudeWeeksView)({ ...report, resets: report.resets.slice(1) })
    );
  }
);
