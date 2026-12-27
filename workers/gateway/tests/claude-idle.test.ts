import assert from "node:assert/strict";

import { select, spendable } from "pool-routing";
import type { Route } from "pool-routing";
import { test } from "vitest";

import {
  recover,
  reservationValid,
  reserve,
  snapshot,
} from "../src/routing/reservations.ts";
import type { State } from "../src/routing/store.ts";
import { RoutingError } from "../src/routing/types.ts";
import { operatorBalanceCurrent } from "../src/team/checked-quota-sampling.ts";
import { teamAvailability } from "../src/team/team-availability.ts";
import {
  age,
  now,
  options,
  opus,
  request,
  route,
  sonnet,
} from "./claude-routes.ts";
import { configFor } from "./team-vault-fixture.ts";

const empty: State = {
  generation: 1,
  keyId: "key",
  revision: 0,
  exclusions: [],
  active: [],
  settled: [],
  pins: [],
  cooldowns: [],
};
const undated = (r: Route, index?: number): Route => ({
  ...r,
  windows: r.windows.map((w, i) =>
    index === undefined || i === index ? { ...w, resetAt: null } : w
  ),
});
const admit = (r: Route, state = empty, at = now) =>
  reserve(options, state, at, [r], request, 1);

test.each([0, 1])(
  "an undated common limit %i keeps its balance and freshness deadline",
  (i) => {
    for (const remaining of [10_000, 2500, 0]) {
      const r = undated(
        route(sonnet, "a", remaining ? [] : [i], remaining || 9000),
        i
      );
      const result = admit(r);
      assert.equal(result instanceof RoutingError, remaining === 0);
      if (result instanceof RoutingError) {
        assert.equal(result.reason, "capacity");
        assert.equal(result.inventory, undefined);
        assert.equal(result.accountLimit, true);
      }
      assert.equal(operatorBalanceCurrent(r, now, now, age), true);
      assert.equal(operatorBalanceCurrent(r, now, now + age + 1, age), false);
      assert.ok(admit(r, empty, now + age + 1) instanceof RoutingError);
      const signal = teamAvailability(
        configFor("fixture"),
        [r],
        empty,
        new Set(),
        now
      );
      assert.deepEqual(signal, {
        reason: remaining ? "candidate" : "limits",
        until: now + age,
      });
    }
  }
);

test("a clock appearing or disappearing never releases or duplicates an active hold", () => {
  const dated = route(sonnet, "a", [], 150);
  for (const [before, after] of [
    [undated(dated), dated],
    [dated, undated(dated)],
  ] as const) {
    const result = admit(before);
    assert.ok(!(result instanceof RoutingError));
    const [hold] = result.state.active;
    assert.ok(hold);
    assert.equal(reservationValid(after, hold, result.state, now, age), true);
    for (const state of [result.state, recover(result.state, now, 2)]) {
      assert.ok(admit(after, state) instanceof RoutingError);
      for (const w of after.windows) {
        assert.equal(
          spendable("claude", w, snapshot(state)),
          w.bucket === "a-seven_day_opus" ? 150 : 50
        );
      }
    }
  }
});

test("an undated zero survives recovery and only a fresh positive observation can serve", () => {
  const r = undated(route(sonnet, "a", [1]));
  const restarted = recover(empty, now + 1, 2);
  for (const at of [now + 1, now + age, now + 604_800_000]) {
    assert.ok(admit(r, restarted, at) instanceof RoutingError);
    const current = {
      ...r,
      observedAt: at,
      windows: r.windows.map((w) => ({ ...w, observedAt: at })),
    };
    assert.ok(admit(current, restarted, at) instanceof RoutingError);
    assert.ok(
      !(
        admit(
          {
            ...current,
            windows: current.windows.map((w) => ({ ...w, remaining: 500 })),
          },
          restarted,
          at
        ) instanceof RoutingError
      )
    );
  }
});

test("only a known unrelated family can ignore an exhausted undated week", () => {
  const r = undated(route());
  const result = admit(r);
  assert.ok(!(result instanceof RoutingError));
  assert.ok(result.state.active[0]?.lastResort);
  assert.equal(
    result.state.active[0].estimates.some((w) =>
      w.bucket.endsWith("-seven_day_opus")
    ),
    false
  );
  for (const model of [opus, "unknown"]) {
    assert.ok(admit({ ...r, model }) instanceof RoutingError);
  }
  assert.ok(
    admit({
      ...r,
      windows: r.windows.map((w) => ({ ...w, shared: true })),
    }) instanceof RoutingError
  );
});

test("a confirmed weekly-only plan keeps the common week and scoped refusals", () => {
  for (const full of [route(), undated(route())]) {
    const weeks = full.windows.slice(1);
    const onlyWeek = {
      ...full,
      noSession: true as const,
      windows: weeks.slice(0, 1),
    };
    const normal = admit(onlyWeek);
    assert.ok(!(normal instanceof RoutingError));
    assert.deepEqual(
      normal.state.active[0]?.estimates.map((w) => w.bucket),
      ["a-seven_day"]
    );
    const scoped = admit({ ...onlyWeek, windows: weeks });
    assert.ok(!(scoped instanceof RoutingError));
    assert.ok(scoped.state.active[0]?.lastResort);
    for (const bad of [
      { ...full, windows: weeks },
      { ...onlyWeek, windows: full.windows },
      { ...onlyWeek, windows: weeks.slice(1) },
      {
        ...onlyWeek,
        windows: onlyWeek.windows.map((w) => ({ ...w, remaining: 0 })),
      },
    ]) {
      assert.ok(admit(bad) instanceof RoutingError);
    }
  }
});

test("an absent reset ranks over the full duration and cannot relax other terms", () => {
  const r = undated(route(sonnet, "a", []));
  const dated = route(sonnet, "b", [], 500);
  assert.equal(
    select({
      routes: [r, dated],
      now,
      maxAgeMs: age,
      estimate: request.estimate,
      snapshot: snapshot(empty),
    }),
    dated
  );
  const [first, ...others] = r.windows;
  assert.ok(first);
  for (const bad of [
    { ...r, provider: "codex" },
    { ...r, windows: others },
    ...[
      { bucket: "a-unknown" },
      { bucket: "b-five_hour" },
      { limit: 0 },
      { periodMs: 0 },
      { resetAt: 0 },
      { resetAt: now },
      { resetAt: now + 18_060_001 },
      { remaining: 10_001 },
      { remaining: 1.5 },
      { observedAt: now - 1 },
      { cadence: "calendar_day" as const },
    ].map((change) => ({
      ...r,
      windows: [{ ...first, ...change }, ...others],
    })),
  ]) {
    assert.ok(admit(bad) instanceof RoutingError);
    assert.equal(operatorBalanceCurrent(bad, now, now, age), false);
  }
});
