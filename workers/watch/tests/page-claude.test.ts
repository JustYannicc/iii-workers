import assert from "node:assert/strict";

import { test } from "vitest";

import { quarter } from "../src/page-quarters.ts";
import { pageStatus } from "../src/page-status.ts";
import { minute, route, sample, start } from "./claude-data.ts";
import type { Route } from "./claude-data.ts";

const opus = "claude-opus-4-6";
const sonnet = "claude-sonnet-4-6";
const haiku = "claude-haiku-5-5";
const now = start + 4 * quarter;
const empty = 10_000;
const opusWeek = [0, 0, empty, 0, 0, 0];
const bothWeeks = [0, 0, empty, empty];
const read = (rows: (at: number) => readonly Route[]) =>
  pageStatus({
    history: [now - quarter, now].map((at) => sample(at, rows(at))),
    now,
    incidents: [],
  });
const level = (rows: (at: number) => readonly Route[]) =>
  read(rows).providers[0]?.level;

test.each([
  [opusWeek, [opus, sonnet], "limited"],
  [[0, 0, 0, empty], [opus], "limited"],
  [opusWeek, [opus], "exhausted"],
  [opusWeek, ["claude-sonnet-5.5"], "exhausted"],
  [bothWeeks, [opus, sonnet], "exhausted"],
  [bothWeeks, [opus, sonnet, haiku], "limited"],
  [bothWeeks, ["claude-fable-5"], "limited"],
  [[empty, 0, empty], [sonnet], "exhausted"],
  [[0, empty, empty], [sonnet], "exhausted"],
  [[0, 0, empty, 0, empty], [sonnet], "exhausted"],
  [[0, 0, empty, 0, 0, empty], [sonnet], "exhausted"],
  [[0, 0, 9999, 0], [sonnet], "exhausted"],
] as const)(
  "spendable quota after use %j with models %j gives %s",
  (used, models, expected) => {
    assert.equal(
      level((at) => models.map((model) => route(at, used, "a", model))),
      expected
    );
  }
);

const partial = (at: number, account = "a") =>
  route(at, opusWeek, account, sonnet);

test("an undated exhausted week still constrains only its own family", () => {
  for (const [model, expected] of [
    [opus, "exhausted"],
    [sonnet, "limited"],
  ] as const) {
    assert.equal(
      level((at) => {
        const r = route(at, opusWeek, "a", model);
        return [
          { ...r, windows: r.windows.map((w) => ({ ...w, resetAt: null })) },
        ];
      }),
      expected
    );
  }
});

test("an optional session does not suppress an alternative to an exhausted family week", () => {
  assert.equal(
    level((at) => {
      const row = partial(at);
      return [{ ...row, windows: row.windows.slice(1) }];
    }),
    "limited"
  );
});

// The seat has a session and a week of its own family, and no other limit.
test.each([
  [[0, 0], opus, "ok"],
  [[empty, 0], opus, "exhausted"],
  [[0, empty], opus, "exhausted"],
  [[0, empty], sonnet, "limited"],
] as const)(
  "a seat without a common week, use %j on %s, reads %s",
  (used, model, expected) => {
    const [session, week] = used;
    const seat = (at: number) => {
      const row = route(at, [session, 0, week], "a", model);
      return {
        ...row,
        windows: row.windows.filter((w) => w.claudeWindow !== "seven_day"),
      };
    };
    assert.equal(
      level((at) => [seat(at)]),
      expected
    );
    // It is no unread account either, and hides nobody's level.
    const { healthy, paid } = read((at) => [seat(at)]).providers[0] ?? {};
    assert.deepEqual([healthy, paid], [1, 1]);
  }
);

test("shared, incomplete, unnamed and conflicting counters cannot establish an exception", () => {
  for (const change of [
    (r: Route) => r.windows.map((w) => ({ ...w, shared: true })),
    // Without the week alone it would be a seat that has none.
    (r: Route) =>
      r.windows.filter(
        (w) => w.claudeWindow !== "seven_day" && w.claudeWindow !== "five_hour"
      ),
    (r: Route) => r.windows.map(({ claudeWindow: _name, ...w }) => w),
    (r: Route) => [...r.windows, ...r.windows.slice(0, 1)],
    (r: Route) => r.windows.map((w) => ({ ...w, unit: "tokens" })),
    (r: Route) => r.windows.map((w) => ({ ...w, periodMs: null })),
  ]) {
    assert.notEqual(
      level((at) => {
        const r = partial(at);
        return [{ ...r, windows: change(r) }];
      }),
      "limited"
    );
  }
  assert.equal(
    level((at) => [partial(at), route(at, [empty, 0, empty], "a", opus)]),
    "exhausted"
  );
});

const other = (at: number, used: number) => route(at, [used, 0], "b", opus);

test("the best ordinary account wins, then limited, even with another slot offline", () => {
  assert.equal(
    level((at) => [partial(at), other(at, 0)]),
    "ok"
  );
  assert.equal(
    level((at) => [partial(at), other(at, 5000)]),
    "tight"
  );
  assert.equal(
    level((at) => [
      partial(at),
      { ...other(at, 0), connected: false, windows: [] },
    ]),
    "limited"
  );
  assert.equal(
    level((at) => [partial(at), partial(at, "b")]),
    "limited"
  );
});

test("a family limit needs consecutive closes and loses confirmation with the evidence", () => {
  const history = [0, 1, 2, 3, 4].map((i) => {
    const at = now + i * quarter;
    return sample(at, [partial(i === 2 ? at - 2 * minute : at)]);
  });
  assert.deepEqual(
    history.map(
      ({ at }, i) =>
        pageStatus({
          history: history.slice(0, i + 1),
          now: at,
          incidents: [],
        }).providers[0]?.level
    ),
    ["unknown", "limited", "unknown", "unknown", "limited"]
  );
});

test("only the coarse level changes, never with request activity or opaque bucket names", () => {
  const idle = read((at) => [partial(at), route(at, opusWeek, "a", opus)]);
  const busy = read((at) =>
    [sonnet, opus].map((model) => {
      const r = route(at, opusWeek, "private", model);
      return {
        ...r,
        healthy: false,
        streams: 9,
        maxStreams: 9,
        windows: r.windows.map((w, i) => ({
          ...w,
          bucket: String(i),
          reserved: w.remaining,
        })),
      };
    })
  );
  assert.equal(JSON.stringify(busy), JSON.stringify(idle));
  assert.deepEqual(idle.providers, [
    {
      provider: "claude",
      healthy: 1,
      paid: 1,
      level: "limited",
      nextResetAt: null,
      deficit: null,
      exactAt: null,
      exhaustionAt: null,
      unit: null,
    },
  ]);
});
