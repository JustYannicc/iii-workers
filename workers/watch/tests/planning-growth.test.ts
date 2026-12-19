import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import { buildPlan } from "../src/planning.ts";
import { Projection } from "../src/report.ts";
import {
  day,
  duplicate,
  from,
  minute,
  provider,
  sample,
  start,
  training,
  week,
} from "./planning-data.ts";

test("two historical reserve misses remain visible after a later account purchase", () => {
  const { breaches, projection } = buildPlan(training, []);
  const [current] = Schema.decodeUnknownSync(Projection)(projection).stages;
  const row = current?.providers[0];
  assert.ok(row);
  assert.equal(row.quality, "ready", row.reason ?? "");
  assert.equal(row.healthy, 2);
  assert.equal(row.baseline, 85);
  assert.equal(row.additional, 0);
  assert.equal(current.monthEndUsd, 50);
  assert.equal(breaches.has(provider), true);
  assert.equal(JSON.stringify(projection).includes("slot"), false);
});

test("matching independent cycles combine demand before comparing it with pool capacity", () => {
  const history = training.history.map((row) =>
    row.at === from ? row : duplicate(row)
  );
  const { projection } = buildPlan({ ...training, history }, [4]);
  const [current, proposed] = projection.stages;
  // Two simultaneous 50-token peaks against two 40-token usable windows.
  assert.equal(current?.providers[0]?.peakGap, 20);
  assert.equal(current?.providers[0]?.weeklyGap, 10);
  assert.equal(current?.providers[0]?.required, 3);
  assert.equal(proposed?.providers[0]?.required, 5);
  assert.equal(proposed?.providers[0]?.additional, 2);
  assert.equal(proposed?.monthEndUsd, 125);
});

test("the planner ignores future samples and agrees on identical duplicate minutes", () => {
  const [first] = training.history;
  assert.ok(first);
  const history = [
    sample(from + minute, 42, 42),
    ...training.history.toReversed(),
    first,
  ];
  assert.deepEqual(
    buildPlan({ ...training, history }, []),
    buildPlan(training, [])
  );
});

test("partial or conflicting evidence cannot support a recommendation", () => {
  const { history, counters } = training;
  for (const evidence of [
    { ...training, history: [...history, sample(start, 1, 1)] },
    { ...training, history: history.filter((row) => row.at !== start + day) },
    { ...training, history: history.filter((row) => row.at !== from - minute) },
    { ...training, counters: counters.slice(0, -1) },
    {
      ...training,
      history: history.map((r) =>
        r.at === from ? { ...r, unavailable: true } : r
      ),
    },
    {
      ...training,
      history: history.map((r) =>
        r.at === start
          ? {
              ...r,
              routes: r.routes.map((route) => ({
                ...route,
                unavailable: true,
              })),
            }
          : r
      ),
    },
    {
      ...training,
      history: history.map((row) =>
        row.at === start + day
          ? {
              ...row,
              routes: row.routes.map((route) => ({
                ...route,
                connected: false,
              })),
            }
          : row
      ),
    },
  ]) {
    const { projection, breaches } = buildPlan(evidence, [1]);
    assert.equal(breaches.size, 0);
    for (const stage of projection.stages) {
      assert.equal(stage.providers[0]?.quality, "learning");
      assert.equal(stage.providers[0]?.baseline, null);
      assert.equal(stage.providers[0]?.required, null);
      assert.equal(stage.annualUsd, null);
    }
  }
});

// Move the weekly reset one day later. A debit on the boundary now
// belongs to the same quota cycle as the end of the previous week.
const shifted = (debit: number) =>
  training.history.map((row) => ({
    ...row,
    routes: row.routes.map((route) => ({
      ...route,
      windows: route.windows.map((w) => {
        if (w.bucket !== "weekly") {
          return w;
        }
        const resetAt = w.resetAt ?? 0;
        const newCycle = row.at >= resetAt - week + day;
        const remaining = row.at === from ? 15 - debit : w.remaining;
        return {
          ...w,
          remaining: newCycle || row.at === from ? remaining : 15,
          resetAt: newCycle ? resetAt + day : resetAt - week + day,
        };
      }),
    })),
  }));

test("current-week spend cannot change the training weeks", () => {
  const before = buildPlan({ ...training, history: shifted(0) }, []);
  assert.deepEqual(buildPlan({ ...training, history: shifted(4) }, []), before);
  assert.equal(before.projection.stages[0]?.providers[0]?.baseline, 85);
});

test("a newly added account must cover the simulated model before it can close a gap", () => {
  const history = training.history.map((row) =>
    row.at === from
      ? {
          ...row,
          routes: row.routes.map((route) =>
            route.account === "added" ? { ...route, model: "other" } : route
          ),
        }
      : row
  );
  const { projection, breaches } = buildPlan({ ...training, history }, []);
  assert.equal(projection.stages[0]?.providers[0]?.required, null);
  assert.equal(breaches.size, 0);
});

test("new model support on the current template does not change historical capacity", () => {
  const history = training.history.map((row) =>
    row.at === from
      ? {
          ...row,
          routes: [
            ...row.routes,
            ...row.routes.map((r) => ({
              ...r,
              model: "other",
              windows: r.windows.map((w) => ({
                ...w,
                bucket: `${w.bucket}-second`,
              })),
            })),
          ],
        }
      : row
  );
  const { projection, breaches } = buildPlan({ ...training, history }, []);
  assert.equal(breaches.size, 0);
  const [row] = projection.stages[0]?.providers ?? [];
  assert.equal(row?.required, null);
  assert.equal(row?.weeklyGap, null);
  assert.equal(row?.peakGap, null);
});

test("every historical template must match regardless of route and window order", () => {
  const history = training.history.map((row) => ({
    ...row,
    routes: [
      ...row.routes.map((route) => ({
        ...route,
        model: "second",
        windows: route.windows.map((w) => ({
          ...w,
          bucket: `${w.bucket}-second`,
        })),
      })),
      ...row.routes,
    ],
  }));
  const ordered = history.map((row) =>
    row.at === from
      ? {
          ...row,
          routes: row.routes
            .toReversed()
            .map((r) => ({ ...r, windows: r.windows.toReversed() })),
        }
      : row
  );
  const ready = buildPlan({ ...training, history: ordered }, []);
  assert.equal(ready.projection.stages[0]?.providers[0]?.required, 2);
  assert.equal(ready.breaches.has(provider), true);

  // Keep every earlier sample intact. Only the final training minute differs.
  for (const change of [
    "missing model",
    "stream limit",
    "window limit",
  ] as const) {
    const altered = ordered.map((row) => {
      if (row.at !== from - minute) {
        return row;
      }
      if (change === "missing model") {
        return { ...row, routes: row.routes.slice(1) };
      }
      const routes = row.routes.map((r) => {
        if (r.model !== "second") {
          return r;
        }
        if (change === "stream limit") {
          return { ...r, maxStreams: r.maxStreams + 1 };
        }
        return { ...r, windows: r.windows.map((w) => ({ ...w, limit: 200 })) };
      });
      return { ...row, routes };
    });
    const result = buildPlan({ ...training, history: altered }, [4]);
    assert.equal(result.breaches.size, 0, change);
    for (const stage of result.projection.stages) {
      const [plan] = stage.providers;
      assert.equal(plan?.required, null, change);
      assert.equal(plan?.additional, null, change);
      assert.equal(plan?.weeklyGap, null, change);
      assert.equal(plan?.peakGap, null, change);
      assert.equal(stage.monthEndUsd, null, change);
    }
  }
});
