import assert from "node:assert/strict";
import {
  chmodSync,
  linkSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Clock, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import { quotaCheck } from "../src/team/checked-quota-sampling.ts";
import {
  agrees,
  decodeInventory,
  inventoryBytes,
  inventoryState,
  readInventory,
  withoutMisfits,
} from "../src/team/operator-inventory.ts";
import { inventoryLifetime } from "../src/team/quota-expectations.ts";
import {
  confirmationCurrent,
  everyMinute,
  nextCapture,
} from "../src/team/scheduled-quota.ts";
import { steppedClock } from "./stepped-clock.ts";
import { route } from "./team-dispatch-fixture.ts";

const slot = {
  account: "one",
  provider: "codex",
  service: false,
  inactive: false,
};
const account = {
  ...slot,
  models: [{ model: route.model, restricted: false }],
  shared: false,
  bucket: "quota",
};
const value = {
  schema: "pool-expected-inventory-v1",
  pool: "example",
  validFrom: 1000,
  validUntil: 11_000,
  accounts: [account],
};
const token = { pool: value.pool, generation: 2, owner: "owner" };
const config = { pool: value.pool, slots: [slot], maxAgeMs: 50 };
const policy = { generation: 2, revision: 0, exclusions: [] };

test("an operator declares topology independently of observation age and policy", () => {
  const parsed = decodeInventory(value);
  assert.equal(inventoryState(parsed, 999), "not_yet_valid");
  const long = { ...parsed, validUntil: 1_001_000 };
  assert.equal(inventoryState(long, 800_999), "current");
  assert.equal(inventoryState(long, 801_000), "expires_soon");
  assert.equal(
    inventoryState({ ...parsed, validUntil: 120_000 }, 61_000),
    "expires_soon"
  );
  assert.equal(inventoryState(parsed, 11_000), "expired");
  assert.throws(() =>
    decodeInventory({ ...value, validUntil: 1001 + inventoryLifetime })
  );
  assert.throws(() => decodeInventory({ ...value, observedAt: 1000 }));
  assert.equal(quotaCheck(token, config, value)(policy, 5000), undefined);
  const start = quotaCheck(token, config, value, true);
  assert.equal(start(policy, 999), undefined);
  assert.equal(start({ ...policy, generation: 1 }, 5000), undefined);
  const tick = start(policy, 5000);
  assert.ok(tick);
  assert.ok(tick.valid(policy, 10_999));
  assert.ok(!tick.valid(policy, 11_000));
  assert.ok(!tick.valid({ ...policy, revision: 2 }, 6000));
  assert.equal(
    quotaCheck(
      token,
      config,
      { ...value, pool: "elsewhere" },
      true
    )(policy, 5000),
    undefined
  );
});

test("the pinned Claude inventory counts Fable once even with several models", () => {
  const claudeWindows = [
    "five_hour",
    "seven_day",
    "seven_day_opus",
    "seven_day_sonnet",
    "seven_day_oauth_apps",
    "seven_day_cowork",
    "seven_day_fable",
  ];
  const models = ["claude-fable-5-2", "claude-sonnet-4-6"].map((model) => ({
    model,
    restricted: false,
  }));
  const entry = { ...account, provider: "claude", models, claudeWindows };
  const parsed = decodeInventory({ ...value, accounts: [entry] });
  assert.deepEqual(parsed.accounts, [entry]);
  assert.throws(() =>
    decodeInventory({
      ...value,
      accounts: [
        { ...entry, claudeWindows: [...claudeWindows, "seven_day_fable"] },
      ],
    })
  );
});

test("a changed restriction, account or window withholds the inventory", () => {
  const parsed = decodeInventory(value);
  const [first] = route.windows;
  assert.ok(first);
  const match = {
    ...route,
    ...slot,
    windows: ["quota-primary", "quota-secondary"].map((bucket) => ({
      ...first,
      bucket,
    })),
  };
  assert.ok(agrees(parsed, [match]));
  const withheld = { ...match, healthy: false, windows: [] };
  assert.ok(!agrees(parsed, [withheld]));
  assert.ok(
    agrees(
      parsed,
      [withheld],
      [{ ...slot, status: "unknown_quota", method: "loopback" }]
    )
  );
  assert.ok(
    !agrees(
      parsed,
      [withheld],
      [{ ...slot, status: "connected", method: "loopback" }]
    )
  );
  const unknown = {
    ...slot,
    status: "unknown_quota" as const,
    method: "loopback" as const,
  };
  assert.ok(
    !agrees(
      parsed,
      [{ ...withheld, windows: match.windows.slice(0, 1) }],
      [unknown]
    )
  );
  assert.ok(!agrees(parsed, [withheld], [{ ...unknown, account: "other" }]));
  assert.ok(!agrees(parsed, [{ ...withheld, healthy: true }], [unknown]));
  assert.ok(!agrees(parsed, [match, match]));
  assert.ok(!agrees(parsed, [{ ...match, account: "two" }]));
  assert.ok(!agrees(parsed, [{ ...match, windows: route.windows }]));
  assert.ok(
    !agrees(parsed, [
      {
        ...match,
        restriction: {
          organization: "org",
          workspace: "",
          project: "",
          product: "",
          group: "",
          expiresAt: 2000,
        },
      },
    ])
  );
  assert.ok(agrees(parsed, [match]));
});

test("each tick opens only a bounded, private, unlinked declaration and never reuses an old one", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "inventory-"));
  const file = path.join(dir, "expected");
  const next = path.join(dir, "next");
  const read = async () => await Effect.runPromise(readInventory(file));
  const text = JSON.stringify(value);
  try {
    assert.equal(await read(), undefined);
    writeFileSync(file, text, { mode: 0o600 });
    assert.deepEqual(await read(), value);
    chmodSync(file, 0o644);
    assert.equal(await read(), undefined);
    chmodSync(file, 0o600);
    linkSync(file, next);
    assert.equal(await read(), undefined);
    unlinkSync(next);
    renameSync(file, next);
    symlinkSync(next, file);
    assert.equal(await read(), undefined);
    unlinkSync(file);
    renameSync(next, file);
    const replace = async (invalid: string) => {
      writeFileSync(next, invalid, { mode: 0o600 });
      renameSync(next, file);
      assert.equal(await read(), undefined);
    };
    await replace(text.replace("{", '{"pool":"other",'));
    await replace(" ".repeat(inventoryBytes + 1));
    await replace("{");
    await replace(JSON.stringify({ ...value, extra: 1 }));
    writeFileSync(next, text, { mode: 0o600 });
    renameSync(next, file);
    assert.deepEqual(await read(), value);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("regular ticks start early in every wall minute and never drift with the work", async () => {
  const times: number[] = [];
  const phases: string[] = [];
  const quarter = 900_000;
  assert.equal(nextCapture(quarter - 60_000), quarter - 59_000);
  assert.equal(nextCapture(quarter - 59_000), quarter + 1000);
  await Effect.runPromise(
    Effect.gen(function* verifyCadence() {
      yield* TestClock.setTime(quarter - 120_000);
      const run = yield* Effect.forkChild(
        everyMinute(
          Effect.gen(function* record() {
            times.push(yield* Clock.currentTimeMillis);
            yield* Effect.sleep(7000);
          }),
          (phase) => {
            phases.push(phase);
          }
        )
      );
      yield* TestClock.adjust(125_000);
      yield* Fiber.interrupt(run);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.deepEqual(phases, [
    "waiting",
    "sampling",
    "waiting",
    "sampling",
    "waiting",
    "sampling",
  ]);
  assert.deepEqual(times, [
    quarter - 119_000,
    quarter - 59_000,
    quarter + 1000,
  ]);
});

const hour = 3_600_000;

// When three ticks come on a clock that moves as the test says.
const threeTicks = async (
  { at, clock }: ReturnType<typeof steppedClock>,
  work: (times: readonly number[]) => void = () => {}
) => {
  const times: number[] = [];
  at.now = 2 * hour;
  await Effect.runPromise(
    everyMinute(
      Effect.suspend(() => {
        times.push(at.now - 2 * hour);
        work(times);
        return times.length === 3 ? Effect.fail("enough") : Effect.void;
      }),
      () => {}
    ).pipe(Effect.ignore, Effect.provideService(Clock.Clock, clock))
  );
  return times;
};

test.each([0, 1, 2, 50])(
  "a timer that ends 1 ms early loses no regular tick when the next look comes %i ms later",
  async (pause) => {
    const times = await threeTicks(steppedClock([-1], [pause]));
    assert.deepEqual(times, [1000 + pause, 61_000, 121_000]);
  }
);

test.each([
  // One captured second is never captured again: the wait lasts until the next.
  { what: "back an hour", off: [0, -hour], times: [1000, 61_000, 121_000] },
  // Nothing captured yet, so the clock's own next second counts.
  { what: "back an hour at first", off: [-hour], times: [61_000 - hour] },
  // Less than a step back: the second that was due stays due.
  { what: "back ten seconds", off: [-10_000], times: [1000, 61_000, 121_000] },
  // Seconds that went by are not made up for.
  {
    what: "forward an hour",
    off: [0, hour],
    times: [1000, hour + 121_000, hour + 181_000],
  },
  { what: "4.9 s late", off: [0, 4900], times: [1000, 65_900, 121_000] },
  { what: "5.1 s late", off: [0, 5100], times: [1000, 121_000, 181_000] },
])("a clock or timer $what costs no more than it must", async (given) => {
  const times = await threeTicks(steppedClock(given.off));
  assert.deepEqual(times.slice(0, given.times.length), given.times);
});

test("a sampler whose clock is set back says before each sleep that it waits", async () => {
  // 31 s back while it waits for the second capture, 91 s of waiting in all.
  const { at, clock } = steppedClock([0, -31_000]);
  const told: string[] = [];
  await Effect.runPromise(
    everyMinute(
      Effect.suspend(() =>
        at.wakes === 3 ? Effect.fail("enough") : Effect.void
      ),
      (phase) => {
        told.push(`${phase} after ${at.wakes}`);
      }
    ).pipe(Effect.ignore, Effect.provideService(Clock.Clock, clock))
  );
  assert.deepEqual(told, [
    "waiting after 0",
    "sampling after 1",
    "waiting after 1",
    "waiting after 2",
    "sampling after 3",
  ]);
});

test("a regular tick that takes longer than a minute is not made up for", async () => {
  const stepped = steppedClock([]);
  const times = await threeTicks(stepped, (seen) => {
    if (seen.length === 1) {
      // Two seconds into the next minute's start.
      stepped.at.now += 62_000;
    }
  });
  assert.deepEqual(times, [1000, 121_000, 181_000]);
});

test("a suspended sampler skips its slot and resumes after the shared deadline renews", async () => {
  const confirmation = new BigInt64Array(new SharedArrayBuffer(8));
  const samples: number[] = [];
  const due = nextCapture(900_000);
  assert.ok(confirmationCurrent(undefined));
  Atomics.store(confirmation, 0, process.hrtime.bigint() - 1n);
  assert.equal(confirmationCurrent(confirmation), false);
  Atomics.store(confirmation, 0, 0n);
  await Effect.runPromise(
    Effect.gen(function* verifyConfirmation() {
      yield* TestClock.setTime(due - 1);
      const run = yield* Effect.forkChild(
        everyMinute(
          Effect.gen(function* record() {
            samples.push(yield* Clock.currentTimeMillis);
          }),
          () => {},
          () => confirmationCurrent(confirmation)
        )
      );
      yield* Effect.yieldNow;
      yield* TestClock.adjust(1);
      yield* Effect.yieldNow;
      assert.deepEqual(samples, []);

      Atomics.store(confirmation, 0, process.hrtime.bigint() + 60_000_000_000n);
      yield* TestClock.adjust(60_000);
      yield* Effect.yieldNow;
      assert.equal(samples.length, 1);
      yield* Fiber.interrupt(run);
    }).pipe(Effect.provide(TestClock.layer()))
  );
});

const claudeSlot = (name: string, shared = false, bucket = name) => ({
  account: name,
  provider: "claude",
  service: false,
  inactive: false,
  models: [{ model: "claude-opus-5-6", restricted: false }],
  shared,
  bucket,
  claudeWindows: ["five_hour", "seven_day"],
});
const claudeReply = (
  accounts: readonly {
    readonly name: string;
    readonly names?: readonly string[];
    readonly bucket?: string;
    readonly shared?: boolean;
  }[]
) => {
  const [first] = route.windows;
  assert.ok(first);
  return {
    inventory: accounts.map(
      ({
        name,
        names = ["five_hour", "seven_day"],
        bucket = name,
        shared = false,
      }) => ({
        ...route,
        account: name,
        provider: "claude",
        model: "claude-opus-5-6",
        windows: names.map((window) => ({
          ...first,
          bucket: `${bucket}-${window}`,
          shared,
        })),
      })
    ),
    capabilities: accounts.map(({ name }) => ({
      account: name,
      provider: "claude",
      method: "loopback" as const,
      status: "connected" as const,
      observedAt: 1000,
    })),
  };
};

test.each([
  ["one more limit", ["five_hour", "seven_day", "seven_day_fable"]],
  ["one limit fewer", ["seven_day"]],
  ["another limit instead", ["five_hour", "seven_day_opus"]],
  ["no limit at all", []],
])("an account with %s is left out of history alone", (_name, names) => {
  const declared = decodeInventory({
    ...value,
    accounts: [claudeSlot("one"), claudeSlot("two")],
  });
  const reply = claudeReply([{ name: "one", names }, { name: "two" }]);
  assert.ok(!agrees(declared, reply.inventory, reply.capabilities));
  const kept = withoutMisfits(declared, reply);
  assert.equal(kept.misfits, 1);
  assert.ok(agrees(declared, kept.inventory, kept.capabilities));
  assert.deepEqual(
    kept.capabilities.map((row) => row.status),
    ["unknown_quota", "connected"]
  );
  const [one, two] = kept.inventory;
  assert.deepEqual([one?.healthy, one?.windows], [false, []]);
  assert.deepEqual(two, reply.inventory[1]);
});

test("keys on one subscription are left out together", () => {
  const declared = decodeInventory({
    ...value,
    accounts: [
      claudeSlot("one", true, "joint"),
      claudeSlot("two", true, "joint"),
      claudeSlot("three"),
    ],
  });
  const joint = { bucket: "joint", shared: true };
  const kept = withoutMisfits(
    declared,
    claudeReply([
      { ...joint, name: "one", names: ["seven_day"] },
      { ...joint, name: "two" },
      { name: "three" },
    ])
  );
  assert.deepEqual(
    kept.inventory.map((r) => r.windows.length),
    [0, 0, 2]
  );
});

test("an inventory that fits is stored unchanged, and a wrong owner still withholds it", () => {
  const declared = decodeInventory({
    ...value,
    accounts: [claudeSlot("one"), claudeSlot("two")],
  });
  const fits = claudeReply([{ name: "one" }, { name: "two" }]);
  assert.deepEqual(withoutMisfits(declared, fits), { ...fits, misfits: 0 });
  for (const wrong of [
    claudeReply([{ name: "one", bucket: "two" }, { name: "two" }]),
    claudeReply([{ name: "one", shared: true }, { name: "two" }]),
    claudeReply([{ name: "one" }, { name: "three" }]),
    claudeReply([{ name: "one" }]),
  ]) {
    const kept = withoutMisfits(declared, wrong);
    assert.equal(kept.misfits, 0);
    assert.ok(!agrees(declared, kept.inventory, kept.capabilities));
  }
});
