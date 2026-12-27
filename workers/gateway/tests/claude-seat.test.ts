// A Claude seat whose plan has no weekly limit for all models: only the proxy's proof in the same
// reading makes it one, from the row that arrives to the declaration it is held against.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import { Redacted, Schema } from "effect";
import type { Route } from "pool-routing";
import { validUndatedLimits } from "pool-routing/claude-windows";
import { onTestFinished, test } from "vitest";

import { leftOut, rememberLeftOut } from "../src/proxy/left-out.ts";
import { readRoutes } from "../src/proxy/route-list.ts";
import { fallbackProof, lastResort } from "../src/routing/claude-fallback.ts";
import { reservationValid, reserve } from "../src/routing/reservations.ts";
import { RoutingError } from "../src/routing/router.ts";
import type { State } from "../src/routing/store.ts";
import { draftInventory } from "../src/team/draft-inventory.ts";
import {
  agrees,
  decodeInventory,
  withoutMisfits,
} from "../src/team/operator-inventory.ts";
import { expectedOperatorQuota } from "../src/team/quota-expectations.ts";
import { completeInventory } from "../src/team/quota-sampling.ts";
import {
  age,
  now,
  options,
  opus,
  request,
  route,
  sonnet,
} from "./claude-routes.ts";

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
  // No row of its own: nothing but the session limits it, also while the only
  // week the seat has is spent.
  for (const spent of ["", "seven_day_fable"]) {
    for (const model of [opus, sonnet]) {
      assert.ok(
        serves(withLimits(seat, noWeek, { model, spent })),
        `${model} beside ${spent}`
      );
    }
  }
  for (const spent of ["five_hour", "seven_day_fable"]) {
    assert.ok(!serves(withLimits(seat, noWeek, { model: fable, spent })));
  }
  assert.ok(
    !serves(withLimits(seat, noWeek, { model: opus, spent: "five_hour" }))
  );
});

const ask = (row: Route) =>
  lastResort({
    routes: [row],
    now,
    maxAgeMs: 60_000,
    estimate: { basis_points: 100 },
    snapshot: { streams: [], charges: [] },
  });

test("an empty Fable week as the only week still leaves Opus the last resort", () => {
  const spent = withLimits(seat, noWeek, { spent: "seven_day_fable" });
  const found = ask(spent);
  // It books the session alone, and the proof still names the whole reading.
  assert.deepEqual(
    found?.route.windows.map((w) => [w.bucket, w.remaining]),
    [["seat-five_hour", 9000]]
  );
  assert.equal(found?.full, spent);
  assert.match(Redacted.value(fallbackProof(spent)), /^[a-f0-9]{64}$/u);
  for (const refused of [
    withLimits(seat, noWeek, { model: fable, spent: "seven_day_fable" }),
    withLimits(seat, noWeek, { spent: "five_hour" }),
    withLimits(seat, {}, { spent: "seven_day_fable" }),
    withLimits(["five_hour"], noWeek, { spent: "five_hour" }),
    withLimits(["five_hour"], noWeek),
    {
      ...spent,
      windows: spent.windows.map((w) =>
        w.bucket.endsWith("-five_hour") ? { ...w, remaining: 50 } : w
      ),
    },
    {
      ...spent,
      windows: spent.windows.map((w) => ({ ...w, shared: true })),
    },
  ]) {
    assert.equal(ask(refused), undefined);
  }
});

// The reading is judged again before the request leaves.
test("a last resort on such a seat holds until its session has no room", () => {
  const spent = withLimits(seat, noWeek, { spent: "seven_day_fable" });
  const decision = reserve(options, empty, now, [spent], request, 1);
  assert.ok(!(decision instanceof RoutingError));
  const { state } = decision;
  const [hold] = state.active;
  assert.ok(hold?.lastResort);
  assert.deepEqual(
    hold.estimates.map((e) => e.bucket),
    ["seat-five_hour"]
  );
  const valid = (row: Route) => reservationValid(row, hold, state, now, age);
  assert.ok(valid(spent));
  assert.ok(!valid(withLimits(seat, noWeek, { spent: "five_hour" })));
  assert.ok(!valid(withLimits(seat, {}, { spent: "seven_day_fable" })));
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

// The sampler compares once more. A miss there costs every account its reading.
test("the sampler takes the seat beside an ordinary account, and only with the proof", () => {
  const two = withLimits(["five_hour", "seven_day"], {}, { account: "two" });
  const slots = ["seat", "two"].map((account) => ({
    account,
    provider: "claude",
    service: false,
    inactive: false,
  }));
  const { accounts, ...declaration } = declared([
    "five_hour",
    "seven_day",
    "seven_day_fable",
  ]);
  const [first] = accounts;
  const expected = expectedOperatorQuota(
    {
      pool: "example",
      generation: 1,
      revision: 0,
      exclusions: [],
      now: 5000,
      maxAgeMs: 60_000,
      slots,
    },
    {
      ...declaration,
      accounts: [
        first,
        {
          ...first,
          account: "two",
          bucket: "two",
          claudeWindows: ["five_hour", "seven_day"],
        },
      ],
    }
  );
  assert.ok(expected);
  const complete = (row: Route) => {
    const rows = [row, two];
    return completeInventory(
      expected,
      rows,
      slots.map(({ account, provider }) => ({
        account,
        provider,
        method: "loopback" as const,
        status: "connected" as const,
      })),
      rows
    );
  };
  assert.ok(complete(withLimits(seat, noWeek)));
  assert.ok(complete(withLimits([...seat, "seven_day"])));
  assert.ok(!complete(withLimits(seat)));
  assert.ok(!complete(withLimits(["five_hour", "seven_day_opus"], noWeek)));
});

test("the draft declares the week, and the declaration fits the seat it came from", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "seat-"));
  const at = Date.now();
  const recent = (row: Route): Route => ({
    ...row,
    aliases: [],
    observedAt: at,
    windows: row.windows.map((w) => ({
      ...w,
      observedAt: at,
      resetAt: at + 3_600_000,
    })),
  });
  const rows = [
    recent(withLimits(seat, noWeek)),
    recent(withLimits(["five_hour", "seven_day"], {}, { account: "two" })),
  ];
  const slots = rows.map(({ account, provider }) => ({
    account,
    provider,
    service: false,
    inactive: false,
  }));
  const server = createServer((req, res) => {
    req.resume();
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        inventory: rows,
        capabilities: slots.map(({ account, provider }) => ({
          account,
          provider,
          method: "loopback",
          status: "connected",
          observedAt: at,
        })),
      })
    );
  });
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const file = (name: string, text: string) => {
    const target = path.join(dir, name);
    writeFileSync(target, text, { mode: 0o600 });
    return target;
  };
  const socket = path.join(dir, "proxy");
  server.listen(socket);
  await once(server, "listening");
  const { text } = await draftInventory(
    {
      POOL_NAME: "example",
      POOL_PROXY_SOCKET: socket,
      POOL_PROXY_KEY_FILE: file("key", randomBytes(32).toString("hex")),
      POOL_ACCOUNTS_FILE: file("accounts", JSON.stringify(slots)),
    },
    at - 1000,
    at + 600_000
  );
  const draft = decodeInventory(JSON.parse(text));
  assert.deepEqual(
    draft.accounts.map((a) =>
      "unsupported" in a ? undefined : new Set(a.claudeWindows)
    ),
    [
      new Set(["five_hour", "seven_day", "seven_day_fable"]),
      new Set(["five_hour", "seven_day"]),
    ]
  );
  assert.ok(agrees(draft, rows));
});

test("the operator report names every account without a week by its place", () => {
  const rows = [
    withLimits(["five_hour", "seven_day"], {}, { account: "two" }),
    withLimits(seat, noWeek),
  ];
  rememberLeftOut(
    rows,
    "v1",
    rows.map(({ account, provider }) => ({ account, provider }))
  );
  assert.deepEqual(leftOut(rows)?.withoutWeek, [2]);
});
