import assert from "node:assert/strict";

import { select } from "pool-routing";
import type { Route } from "pool-routing";
import { test } from "vitest";

import {
  finish,
  recover,
  reservationValid,
  reserve,
  snapshot,
} from "../src/routing/reservations.ts";
import type { State } from "../src/routing/store.ts";
import { RoutingError } from "../src/routing/types.ts";
import {
  age,
  now,
  options,
  opus,
  request,
  route,
  sonnet,
} from "./claude-routes.ts";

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
const admit = (routes: Route[], state = empty, attempt: 1 | 2 = 1) =>
  reserve(options, state, now, routes, request, attempt);
const ok = (decision: ReturnType<typeof admit>) => {
  assert.ok(!(decision instanceof RoutingError), "expected a reservation");
  const [hold] = decision.state.active;
  assert.ok(hold);
  return { ...decision, hold };
};
const refuse = (result: ReturnType<typeof admit>) => {
  assert.ok(result instanceof RoutingError && result.reason === "capacity");
};
const settled = (
  { state, hold }: ReturnType<typeof ok>,
  kind: "completed" | "interrupted" | "never_dispatched" = "completed"
) => finish(state, now, hold, { kind }, options.pinMs);
const buckets = (rows: readonly { bucket: string }[]) =>
  rows.map((r) => r.bucket).toSorted();
test("a fallback hold and every debit stay on the applicable counters, with no pin", () => {
  const r = route();
  const decision = ok(admit([r]));
  const { hold } = decision;
  assert.equal(hold.pin, null);
  assert.deepEqual(decision.state.pins, []);
  const names = [
    "a-five_hour",
    "a-seven_day",
    "a-seven_day_sonnet",
    "a-seven_day_oauth_apps",
    "a-seven_day_cowork",
  ].toSorted();
  assert.deepEqual(buckets(hold.estimates), names);
  assert.equal(reservationValid(r, hold, decision.state, now, age), true);
  assert.equal(
    reservationValid(
      route(sonnet, "a", [2, 3]),
      hold,
      decision.state,
      now,
      age
    ),
    false
  );
  for (const result of [
    settled(decision),
    settled(decision, "interrupted"),
    recover(decision.state, now, 2),
  ]) {
    assert.deepEqual(buckets(result.settled), names);
    assert.deepEqual(result.pins, []);
    assert.ok(result.settled.every((c) => c.amount === 100));
  }
  assert.deepEqual(settled(decision, "never_dispatched").settled, []);
});
test("an exhausted family week refuses its own 5.6 model and still serves the other", () => {
  const week = { opus: 2, sonnet: 3 };
  for (const [model, own, other] of [
    ["claude-opus-5-6", week.opus, week.sonnet],
    ["claude-sonnet-5-6", week.sonnet, week.opus],
  ] as const) {
    refuse(admit([route(model, "a", [own])]));
    const { ticket, hold } = ok(admit([route(model, "a", [other])]));
    assert.equal(ticket.account, "a");
    assert.equal(hold.estimates.length, 5);
  }
});
test("an eligible ordinary route always wins, even with a pin to the exhausted slot", () => {
  const first = ok(admit([route(sonnet, "a", [])]));
  const state = settled(first);
  assert.equal(state.pins[0]?.account, "a");
  for (const attempt of [1, 2] as const) {
    const result = ok(
      admit([route(), route(sonnet, "b", [], 100)], state, attempt)
    );
    assert.equal(result.ticket.account, "b");
    assert.equal(result.hold.estimates.length, 5);
  }
});
test("last resort ignores warm preference and works on re-admission", () => {
  const state = settled(ok(admit([route(sonnet, "b", [])])));
  const retry = ok(admit([route(), route(sonnet, "b", [2], 1000)], state, 2));
  assert.equal(retry.ticket.account, "a");
  assert.equal(retry.hold.pin, null);
  assert.deepEqual(retry.state.pins, state.pins);
});
test("an observed raw family zero must be the only problem", () => {
  const r = route();
  const [first] = r.windows;
  assert.ok(first);
  for (const j of [0, 1, 3, 4, 5]) {
    refuse(admit([route(sonnet, "a", [2, j])]));
  }
  for (const bad of [
    route(opus),
    route("alias"),
    route(sonnet, "a", [2], 99),
    { ...r, connected: false },
    { ...r, healthy: false },
    { ...r, inactive: true },
    { ...r, provider: "codex" },
    { ...r, observedAt: now - age - 1 },
    { ...r, windows: r.windows.map((w) => ({ ...w, shared: true })) },
    { ...r, windows: r.windows.slice(1) },
    {
      ...r,
      windows: r.windows.map((w, i) => (i === 2 ? { ...w, resetAt: now } : w)),
    },
    {
      ...r,
      windows: r.windows.map((w, i) =>
        i === 2 ? { ...w, observedAt: now - age - 1 } : w
      ),
    },
    { ...r, windows: [...r.windows, { ...first, bucket: "a-unknown" }] },
  ]) {
    refuse(admit([bad]));
  }
  const low = route(sonnet, "a", []);
  const held = ok(admit([low])).state;
  const onlyLocalZero = {
    ...low,
    windows: low.windows.map((w, i) =>
      i === 2 ? { ...w, remaining: 100 } : w
    ),
  };
  // The running request is not booked on the other family's week.
  assert.equal(ok(admit([onlyLocalZero], held)).hold.lastResort, undefined);
  refuse(admit([route(sonnet, "a", [2], 100)], held));
});
test("no fabricated optional counters", () => {
  const r = route();
  const result = ok(admit([{ ...r, windows: r.windows.slice(0, 3) }]));
  assert.deepEqual(buckets(result.hold.estimates), [
    "a-five_hour",
    "a-seven_day",
  ]);
});
test("every ordinary successful prefix keeps the same ticket choice and books only what applies", () => {
  const pool = [
    route(),
    route(sonnet, "b", [], 1300),
    route(sonnet, "c", [], 1000),
  ];
  let state = empty;
  for (let i = 0; i < 23; i += 1) {
    const ordinary = select({
      routes: pool,
      now,
      maxAgeMs: age,
      estimate: request.estimate,
      snapshot: snapshot(state),
      pin: state.pins[0]?.account,
    });
    assert.ok(ordinary);
    const x = ok(admit(pool, state));
    assert.equal(x.ticket.account, ordinary.account);
    assert.deepEqual(
      buckets(x.hold.estimates),
      buckets(ordinary.windows).filter((b) => !b.endsWith("_opus"))
    );
    state = settled(x);
  }
  assert.equal(
    select({
      routes: pool,
      now,
      maxAgeMs: age,
      estimate: request.estimate,
      snapshot: snapshot(state),
    }),
    undefined
  );
  assert.equal(ok(admit(pool, state)).ticket.account, "a");
});

test("Opus and other known models drop only unrelated family counters", () => {
  const other = "claude-haiku-5-5";
  for (const [model, zeros, expected] of [
    [opus, [3], ["a-seven_day_opus"]],
    [other, [2, 3], []],
    [other, [3], []],
  ] as const) {
    const decision = ok(admit([route(model, "a", [...zeros])]));
    assert.deepEqual(
      buckets(decision.hold.estimates),
      [
        "a-five_hour",
        "a-seven_day",
        ...expected,
        "a-seven_day_cowork",
        "a-seven_day_oauth_apps",
      ].toSorted()
    );
  }
  // A second family's week that is almost empty does not matter either.
  const low = route(other, "a", [3]);
  const { hold } = ok(
    admit([
      {
        ...low,
        windows: low.windows.map((w, i) =>
          i === 2 ? { ...w, remaining: 99 } : w
        ),
      },
    ])
  );
  assert.ok(hold.lastResort);
});

const exhausted = (model: string) => {
  const r = route(model, "a", []);
  const [, week] = r.windows;
  assert.ok(week);
  return {
    ...r,
    windows: [
      ...r.windows,
      { ...week, bucket: "a-seven_day_fable", remaining: 0 },
    ],
  };
};
test("an exhausted seventh window only excludes Fable on a known private slot", () => {
  refuse(admit([exhausted("claude-fable-5-2")]));
  refuse(admit([exhausted("claude-fable-5-3")]));
  const r = exhausted(sonnet);
  const { hold, state } = ok(admit([r]));
  assert.deepEqual(buckets(hold.estimates), [
    "a-five_hour",
    "a-seven_day",
    "a-seven_day_cowork",
    "a-seven_day_oauth_apps",
    "a-seven_day_sonnet",
  ]);
  assert.ok(reservationValid(r, hold, state, now, age));
});

test("Sonnet needs a last resort only once the Fable week is empty", () => {
  const r = exhausted(sonnet);
  const withBalance = (remaining: number) => ({
    ...r,
    windows: r.windows.map((w) =>
      w.bucket === "a-seven_day_fable" ? { ...w, remaining } : w
    ),
  });
  for (const left of [9000, 99, 1]) {
    const { hold } = ok(admit([withBalance(left)]));
    assert.equal(hold.lastResort, undefined);
    assert.ok(!buckets(hold.estimates).includes("a-seven_day_fable"));
  }
  const fallback = ok(admit([r]));
  assert.ok(fallback.hold.lastResort);
  assert.ok(!buckets(fallback.hold.estimates).includes("a-seven_day_fable"));
});
