import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import { ClaudeWeeksView } from "health-contract/claude-weeks";
import { call, eventText, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { claudeWeeksLive } from "../src/claude-weeks-source.ts";
import { weekReport } from "../src/claude-weeks-view.ts";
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
