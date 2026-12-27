// A Claude seat whose plan has no weekly limit for all models: only the proxy's proof in the same
// reading makes it one, from the row that arrives to the declaration it is held against.
import assert from "node:assert/strict";

import { Schema } from "effect";
import type { Route } from "pool-routing";
import { validUndatedLimits } from "pool-routing/claude-windows";
import { test } from "vitest";

import { readRoutes } from "../src/proxy/route-list.ts";
import { reserve } from "../src/routing/reservations.ts";
import { RoutingError } from "../src/routing/router.ts";
import type { State } from "../src/routing/store.ts";
import {
  agrees,
  decodeInventory,
  withoutMisfits,
} from "../src/team/operator-inventory.ts";
import { now, options, opus, request, route, sonnet } from "./claude-routes.ts";

const fable = "claude-fable-5-2";
const asJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json));
const empty: State = {
  revision: 0,
  generation: 1,
  keyId: "",
  exclusions: [],
  active: [],
  settled: [],
  cooldowns: [],
  pins: [],
};

const withLimits = (
  names: readonly string[],
  marks: Pick<Route, "noSession" | "noWeek"> = {},
  { model = opus, account = "seat", spent = "" } = {}
): Route => {
  const full = route(model, account, []);
  const [first] = full.windows;
  assert.ok(first);
  return {
    ...full,
    ...marks,
    windows: names.map((name) => ({
      ...first,
      bucket: `${account}-${name}`,
      periodMs: name === "five_hour" ? 18_000_000 : 604_800_000,
      remaining: name === spent ? 0 : 9000,
    })),
  };
};
const noWeek = { noWeek: true } as const;
const seat = ["five_hour", "seven_day_fable"];

test.each([
  { names: seat, marks: noWeek, valid: true },
  { names: [...seat, "seven_day_opus"], marks: noWeek, valid: true },
  { names: seat, marks: {}, valid: false },
  { names: [...seat, "seven_day"], marks: noWeek, valid: false },
  { names: ["five_hour"], marks: noWeek, valid: false },
  { names: ["five_hour", "seven_day_cowork"], marks: noWeek, valid: false },
  { names: ["seven_day_fable"], marks: noWeek, valid: false },
  {
    names: ["seven_day_fable"],
    marks: { noSession: true, noWeek: true },
    valid: false,
  },
  { names: ["five_hour", "seven_day"], marks: {}, valid: true },
  { names: ["seven_day"], marks: { noSession: true }, valid: true },
] as const)(
  "limits $names marked $marks: $valid",
  ({ names, marks, valid }) => {
    const row = withLimits(names, marks);
    assert.equal(validUndatedLimits(row), valid);
    assert.equal(
      validUndatedLimits({
        ...row,
        windows: row.windows.map((w) => ({ ...w, resetAt: null })),
      }),
      valid
    );
  }
);

test("the mark is Claude's alone", () => {
  const row = withLimits(["secondary"], noWeek);
  assert.equal(validUndatedLimits({ ...row, provider: "codex" }), false);
});

// Watch knows such a seat by its limits, so none may arrive without the proof.
test("a reading without a week and without the proof loses its limits, and only that account", () => {
  const proven = withLimits(seat, noWeek);
  const bare = withLimits(seat, {}, { account: "bare" });
  const other = withLimits(["five_hour", "seven_day"], {}, { account: "two" });
  const list = readRoutes(asJson(JSON.stringify([proven, bare, other])));
  assert.deepEqual(
    list?.routes.map((r) => [r.account, r.healthy, r.windows.length]),
    [
      ["seat", true, 2],
      ["bare", false, 0],
      ["two", true, 2],
    ]
  );
  assert.deepEqual([...(list?.refused.keys() ?? [])], ["bare"]);
});

const serves = (row: Route) =>
  !(reserve(options, empty, now, [row], request, 1) instanceof RoutingError);

test("a spent week holds back its own family, and the session all of them", () => {
  const all = [...seat, "seven_day_opus", "seven_day_sonnet"];
  for (const [spent, held] of [
    ["", []],
    ["seven_day_opus", [opus]],
    ["seven_day_sonnet", [sonnet]],
    ["seven_day_fable", [fable]],
    ["five_hour", [opus, sonnet, fable]],
  ] as const) {
    for (const model of [opus, sonnet, fable]) {
      assert.equal(
        serves(withLimits(all, noWeek, { model, spent })),
        !held.some((name) => name === model),
        `${spent} and ${model}`
      );
    }
  }
  // No row of its own: nothing but the session limits it.
  assert.ok(serves(withLimits(seat, noWeek, { model: opus })));
});

const declared = (claudeWindows: readonly string[]) =>
  decodeInventory({
    schema: "pool-expected-inventory-v1",
    pool: "example",
    validFrom: 1000,
    validUntil: 11_000,
    accounts: [
      {
        account: "seat",
        provider: "claude",
        service: false,
        inactive: false,
        models: [{ model: opus, restricted: false }],
        shared: false,
        bucket: "seat",
        claudeWindows,
      },
    ],
  });
const reply = (row: Route) => ({
  inventory: [row],
  capabilities: [
    {
      account: "seat",
      provider: "claude",
      method: "loopback" as const,
      status: "connected" as const,
      observedAt: now,
    },
  ],
});

test.each([
  {
    name: "the proof excuses the week",
    row: withLimits(seat, noWeek),
    fits: true,
  },
  { name: "nothing else does", row: withLimits(seat), fits: false },
  {
    name: "a week that appears needs no new declaration",
    row: withLimits([...seat, "seven_day"]),
    fits: true,
  },
  {
    name: "it excuses no other limit",
    row: withLimits(["five_hour", "seven_day_opus"], noWeek),
    fits: false,
  },
  {
    name: "nor one more",
    row: withLimits([...seat, "seven_day_opus"], noWeek),
    fits: false,
  },
])("a seat declared with a week: $name", ({ row, fits }) => {
  const declaration = declared(["five_hour", "seven_day", "seven_day_fable"]);
  const { inventory, capabilities } = reply(row);
  assert.equal(agrees(declaration, inventory, capabilities), fits);
  assert.equal(withoutMisfits(declaration, reply(row)).misfits, fits ? 0 : 1);
});
