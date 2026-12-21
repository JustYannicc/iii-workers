import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { testLayer } from "iii-effect";
import { layer as sqlLayer } from "iii-effect-adapters/sql-client";
import { test } from "vitest";

import {
  balancesCurrent,
  quotaCheck,
  sampleCheckedQuota,
} from "../src/team/checked-quota-sampling.ts";
import { route } from "./team-dispatch-fixture.ts";

const fixture = () => {
  const token = { pool: "example", owner: "writer", generation: 2 };
  const slot = {
    provider: "codex",
    account: "one",
    inactive: false,
    service: false,
  };
  const config = { pool: token.pool, maxAgeMs: 50, slots: [slot] };
  const state = {
    generation: token.generation,
    revision: 1,
    exclusions: [{ provider: "codex", model: "hidden" }],
  };
  const evidence = {
    pool: token.pool,
    generation: state.generation,
    revision: state.revision,
    observedAt: 1000,
    validUntil: 1050,
    accounts: [
      {
        ...slot,
        bucket: "one",
        shared: false,
        models: [
          { model: "first", restricted: false },
          { model: "hidden", restricted: true },
          { model: "other", restricted: true },
        ],
      },
    ],
  };
  return { token, config, state, evidence };
};

test("later evidence edits cannot extend the original validity interval", () => {
  const { token, config, state, evidence } = fixture();
  const start = quotaCheck(token, config, evidence);
  evidence.validUntil = 2000;
  evidence.accounts.length = 0;
  const tick = start(state, 1010);
  assert.ok(tick);
  assert.equal(tick.valid(state, 1049), true);
  assert.equal(tick.valid(state, 1050), false);
  assert.equal(tick.valid(state, 1009), false);
  assert.equal(tick.valid(state, 1010), true);
});

test("a newer revision or different exclusion can leave the same model enabled", () => {
  const { token, config, state, evidence } = fixture();
  const tick = quotaCheck(token, config, evidence)(state, 1000);
  assert.ok(tick);
  assert.equal(tick.valid({ ...state, revision: 3 }, 1001), false);
  assert.equal(tick.valid({ ...state, generation: 3 }, 1001), false);
  const [excluded] = state.exclusions;
  assert.ok(excluded);
  excluded.model = "other";
  assert.equal(tick.valid(state, 1001), false);
});

test("pool, slot and age checks bind both ends of the tick", () => {
  const { token, config, state, evidence } = fixture();
  assert.equal(
    quotaCheck({ ...token, pool: "other" }, config, evidence)(state, 1000),
    undefined
  );
  assert.equal(
    quotaCheck({ ...token, generation: 1 }, config, evidence)(state, 1000),
    undefined
  );
  assert.equal(quotaCheck(token, config, undefined)(state, 1000), undefined);
  const tick = quotaCheck(token, config, { ...evidence, validUntil: 2000 })(
    state,
    1000
  );
  assert.ok(tick);
  assert.equal(tick.valid(state, 1051), false);
  config.slots.length = 0;
  assert.equal(tick.valid(state, 1010), false);
});

test("the checked adapter rejects an engine SQL client before any input", async () => {
  const { token, config, evidence } = fixture();
  let reads = 0;
  const unexpected = Effect.die("unexpected read");
  const sample = sampleCheckedQuota(
    token,
    {
      config,
      declaration: Effect.sync(() => {
        reads += 1;
        return evidence;
      }),
      inventory: unexpected,
      capabilities: unexpected,
      current: unexpected,
      router: {
        quotaView: () => unexpected,
      },
    },
    "regular"
  );
  const layer = sqlLayer({ dialect: "postgres" }).pipe(
    Layer.provide(testLayer())
  );
  const failure = await Effect.runPromise(
    sample.pipe(Effect.flip, Effect.provide(layer))
  );
  assert.equal(failure._tag, "CaptureUnconfirmed");
  assert.equal(reads, 0);
});

test("a balance cannot outlive the routing debit it might need, even when the database clock leads", () => {
  const connected = {
    provider: "codex",
    account: "one",
    method: "loopback",
    status: "connected",
  } as const;
  const at = 180_000;
  const inventory = [
    {
      ...route,
      ...connected,
      observedAt: at,
      windows: route.windows.map((w) => ({ ...w, observedAt: at - 60_000 })),
    },
  ];
  const accepts = (input: typeof route) =>
    balancesCurrent([input], [connected], at, at, 60_000);
  const base = { ...route, ...connected, observedAt: at };
  assert.ok(!accepts({ ...base, observedAt: at + 1, windows: [] }));
  assert.ok(!accepts({ ...base, observedAt: at - 60_001, windows: [] }));
  const windows = (observedAt: number, resetAt: number) =>
    base.windows.map((w) => ({ ...w, observedAt, resetAt }));
  assert.ok(!accepts({ ...base, windows: windows(at + 1, at + 2) }));
  assert.ok(
    !accepts({ ...base, billing: "metered", windows: windows(at, at) })
  );
  assert.ok(
    accepts({ ...base, billing: "metered", windows: windows(at, at + 1) })
  );
  assert.ok(balancesCurrent(inventory, [connected], at, at, 60_000));
  assert.ok(!balancesCurrent(inventory, [connected], at + 1, at, 60_000));
  assert.ok(!balancesCurrent(inventory, [connected], at, at + 1, 60_000));
  assert.ok(
    !balancesCurrent(
      inventory,
      [{ ...connected, status: "not_rotated" }],
      at + 1,
      at,
      60_000
    )
  );
  assert.ok(
    balancesCurrent(
      inventory,
      [{ ...connected, status: "disconnected" }],
      at + 1,
      at,
      60_000
    )
  );
});
