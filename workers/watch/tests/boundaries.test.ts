import assert from "node:assert/strict";

import { test } from "vitest";

import { predictWeek } from "../src/calibration.ts";
import { buildPlan } from "../src/planning.ts";
import { historyFor } from "./boundary-data.ts";
import { day, from, minute, provider, start, week } from "./planning-data.ts";

test("the local week boundary does not refill a daily balance", () => {
  const input = historyFor(
    start,
    2,
    [
      [10_070, 66, 66],
      [10_090, 1, 0],
    ],
    720,
    true
  );
  const [opening] = historyFor(from, 1, [], 720, true).history;
  assert.ok(opening);
  const { projection, breaches } = buildPlan(
    { ...input, history: [...input.history, opening] },
    []
  );
  const row = projection.stages[0]?.providers[0];
  assert.equal(row?.peakGap, 1);
  assert.equal(row.bindingAt, start + 6 * day + 725 * minute);
  assert.equal(row.required, 3);
  assert.equal(breaches.size, 0);
});

test("offline calibration carries spend through a partial refill", () => {
  const prior = historyFor(start, 2, [], 0, false);
  const forecast = predictWeek(prior, provider, from, {
    ...prior.policy,
    capturedAt: from - minute,
  });
  assert.ok(forecast);
  const actual = historyFor(
    from,
    1,
    [
      [10, 66, 66],
      [1441, 66, 0],
      [1444, 0, 1],
    ],
    0,
    false
  );
  assert.equal(forecast.compare(actual)?.actualPeakGap, 1);
});

test.each(["duration", "calendar"])(
  "unmatched %s limits only withhold sizing for competing routes",
  (kind) => {
    const input = historyFor(start, 2, [], 0, true);
    const [opening] = historyFor(from, 1, [], 0, true).history;
    assert.ok(opening);
    for (const separate of [false, true]) {
      const history = [...input.history, opening].map(({ at, routes }) => ({
        at,
        routes: routes.map((r, i) => {
          const periodMs = i === 0 ? day : 5 * 60 * minute;
          const limit = i === 0 ? 100 : 50;
          const windows = r.windows.map((w) => {
            if (w.shared) {
              return w;
            }
            if (kind === "calendar") {
              return {
                ...w,
                cadence: "calendar_day" as const,
                timeZone: "Europe/Berlin",
                resetAt: at + day - ((at - start) % day),
                limit,
                remaining: limit,
              };
            }
            return {
              ...w,
              periodMs,
              resetAt: at + periodMs - ((at - start) % periodMs),
            };
          });
          return { ...r, model: separate ? r.account : r.model, windows };
        }),
      }));
      const { projection, breaches } = buildPlan({ ...input, history }, []);
      const [stage] = projection.stages;
      assert.ok(stage);
      const row = stage?.providers[0];
      assert.equal(row?.quality, separate ? "ready" : "learning");
      assert.equal(
        row.reason,
        separate ? null : "Quota windows for the same model cannot be compared"
      );
      assert.equal(row.required, separate ? 2 : null);
      assert.equal(stage.annualUsd, separate ? 600 : null);
      assert.equal(breaches.size, 0);
    }
  }
);

test("a second miss can finish in the following week before either daily reset", () => {
  const input = historyFor(
    start,
    2,
    [
      [800, 66, 66],
      [801, 1, 0],
      [10_070, 66, 66],
      [10_090, 1, 0],
    ],
    720,
    true
  );
  const [opening] = historyFor(from, 1, [], 720, true).history;
  assert.ok(opening);
  const { projection, breaches } = buildPlan(
    { ...input, history: [...input.history, opening] },
    []
  );
  const row = projection.stages[0]?.providers[0];
  assert.equal(row?.peakGap, 1);
  assert.equal(row.required, 3);
  assert.equal(breaches.has(provider), true);
});

test("a continuing shortfall is counted once across a week boundary", () => {
  const input = historyFor(
    start,
    2,
    [
      [10_070, 66, 66],
      [10_071, 1, 0],
      [10_090, 1, 0],
    ],
    720,
    true
  );
  const [opening] = historyFor(from, 1, [], 720, true).history;
  assert.ok(opening);
  const { projection, breaches } = buildPlan(
    { ...input, history: [...input.history, opening] },
    []
  );
  assert.equal(projection.stages[0]?.providers[0]?.peakGap, 2);
  assert.equal(breaches.size, 0);
});

test.each([true, false])(
  "a noon reset spans Sunday and Monday (shared day %s)",
  (sharedDay) => {
    const usage = sharedDay ? 33 : 66;
    const input = historyFor(
      start,
      2,
      [
        [800, usage, usage],
        [801, 1, 0],
        [10_070, usage, usage],
        [10_090, 1, 0],
      ],
      720,
      !sharedDay,
      true,
      sharedDay
    );
    const [opening] = historyFor(
      from,
      1,
      [],
      720,
      !sharedDay,
      true,
      sharedDay
    ).history;
    assert.ok(opening);
    const { projection, breaches } = buildPlan(
      { ...input, history: [...input.history, opening] },
      []
    );
    const row = projection.stages[0]?.providers[0];
    assert.equal(row?.peakGap, 1);
    assert.equal(row.bindingAt, start + 720 * minute);
    assert.equal(row.required, sharedDay ? null : 3);
    assert.equal(breaches.has(provider), true);
  }
);

test.each([5, 6, 7])("Monday's %i units use Monday's larger roster", (next) => {
  const input = historyFor(
    start,
    2,
    [
      [10_070, 30, 0],
      [10_090, next, 0],
    ],
    720,
    false,
    true,
    true
  );
  const [opening] = historyFor(from, 1, [], 720, false, true, true).history;
  assert.ok(opening);
  const roster = {
    ...input.roster,
    intervals: [
      { team: "team", from: start, to: start + week, enrolled: 4 },
      { team: "team", from: start + week, to: null, enrolled: 8 },
    ],
  };
  const { projection } = buildPlan(
    { ...input, roster, history: [...input.history, opening] },
    []
  );
  const row = projection.stages[0]?.providers[0];
  assert.equal(row?.peakGap, Math.max(0, next - 6));
  assert.equal(row.required, next <= 6 ? 2 : null);
});

test("two concurrent daily caps on one account cannot double the opening credit", () => {
  const input = historyFor(start, 2, [[20_150, 61, 66]], 720, false, true);
  const [opening] = historyFor(
    from,
    1,
    [[-10, 61, 66]],
    720,
    false,
    true
  ).history;
  assert.ok(opening);
  const history = [...input.history, opening].map(({ at, routes }) => ({
    at,
    routes: routes.map((r) => ({
      ...r,
      windows: r.windows.flatMap((w) =>
        w.periodMs === day ? [w, { ...w, bucket: `${w.bucket}-second` }] : [w]
      ),
    })),
  }));
  const source = { ...input, history };
  const { projection, breaches } = buildPlan(source, []);
  const [stage] = projection.stages;
  assert.ok(stage);
  assert.equal(stage.providers[0]?.quality, "learning");
  assert.equal(stage.providers[0]?.required, null);
  assert.equal(stage.annualUsd, null);
  assert.equal(breaches.size, 0);
  assert.equal(
    predictWeek(source, provider, from, {
      ...input.policy,
      capturedAt: from - minute,
    }),
    undefined
  );
});

test("a pre-refill observation cannot attest the next opening balance", () => {
  const prior = historyFor(start, 2, [], 0, false, true);
  const forecast = predictWeek(prior, provider, from, {
    ...prior.policy,
    capturedAt: from - minute,
  });
  assert.ok(forecast);
  const held = historyFor(from, 1, [], 0, false, true);
  const history = held.history.map((row) =>
    row.at === from
      ? {
          ...row,
          routes: row.routes.map((r) => ({
            ...r,
            windows: r.windows.map((w) => ({
              ...w,
              observedAt: from - minute,
            })),
          })),
        }
      : row
  );
  assert.equal(forecast.compare({ ...held, history }), undefined);
});
