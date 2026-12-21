import assert from "node:assert/strict";
import { chmodSync, copyFileSync, writeFileSync } from "node:fs";

import { Effect } from "effect";
import { test } from "vitest";

import { acknowledged, proposal } from "../src/capture/operator.ts";
import {
  hour,
  operatorReader,
  pinMessage,
  withLatest,
} from "../src/capture/pin.ts";
import type { Pending, PinWriter, SignedPin } from "../src/capture/pin.ts";
import { example, token } from "./capture-fixture.ts";

const run = Effect.runPromise;
interface Fixture {
  pins: PinWriter;
  pending: Pending;
  arm: () => void;
  pin: SignedPin;
  active: { value: boolean };
  published: () => string | undefined;
}

// Run the same transitions against each adapter, with a fresh scope per test.
export const conformance = (create: () => Fixture) => {
  test("one pending reservation wins, once, and only it may advance", async () => {
    const { pins, arm, pending, pin, published } = create();
    arm();
    const results = await Promise.all([
      run(Effect.result(pins.reserve(pending))),
      run(Effect.result(pins.reserve(pending))),
    ]);
    assert.deepEqual(results.map((r) => r._tag).toSorted(), [
      "Failure",
      "Success",
    ]);
    assert.equal(published(), undefined);
    await run(pins.publish(pending, pin));
    assert.notEqual(published(), undefined);
    await run(Effect.flip(pins.publish(pending, pin)));
    await run(Effect.flip(pins.reserve(pending)));
  });
  test("cannot publish without a reservation or swap ids", async () => {
    const { pins, pending, pin, arm, published } = create();
    arm();
    await run(Effect.flip(pins.publish(pending, pin)));
    await run(pins.reserve(pending));
    await run(
      Effect.flip(pins.publish(pending, { ...pin, cutoffId: "a".repeat(64) }))
    );
    assert.equal(published(), undefined);
  });
  test.each([
    "epoch",
    "predecessor",
    "generation",
    "owner",
    "slot",
    "cutoffId",
    "pool",
    "takeover",
  ])("both transitions reject a changed %s", async (field) => {
    await Promise.all(
      [false, true].map(async (reserved) => {
        const { pins, pending, arm, pin, active, published } = create();
        arm();
        if (reserved) {
          await run(pins.reserve(pending));
        }
        const changed = { ...pending, token: { ...pending.token } };
        switch (field) {
          case "generation": {
            changed.token.generation += 1;
            break;
          }
          case "slot": {
            changed.slot += hour;
            break;
          }
          case "owner": {
            changed.token.owner = "replacement";
            break;
          }
          case "pool": {
            changed.token.pool = "another";
            break;
          }
          case "takeover": {
            active.value = false;
            break;
          }
          case "epoch": {
            changed.epoch = "a".repeat(64);
            break;
          }
          case "predecessor": {
            changed.predecessor = "b".repeat(64);
            break;
          }
          default: {
            changed.cutoffId = "c".repeat(64);
          }
        }
        await run(
          Effect.flip(
            reserved ? pins.publish(changed, pin) : pins.reserve(changed)
          )
        );
        assert.equal(published(), undefined);
      })
    );
  });
};
conformance(example);

test("a copied acknowledgement cannot arm a restored lease, a later hour or a new issuer", async () => {
  const old = example();
  const next = example();
  old.arm();
  assert.ok(acknowledged(old.dir, old.pending));
  assert.equal(acknowledged(next.dir, next.pending), false);
  assert.deepEqual(next.pending.token, old.pending.token);
  assert.notEqual(next.pending.epoch, old.pending.epoch);
  copyFileSync(old.file("arm"), next.file("arm"));
  assert.equal(acknowledged(next.dir, next.pending), false);
  assert.equal(
    acknowledged(old.dir, proposal(token, "initial", Date.now())),
    false
  );
  await run(Effect.flip(next.pins.reserve(next.pending)));
  chmodSync(old.file("arm"), 0o644);
  assert.equal(acknowledged(old.dir, old.pending), false);
  assert.throws(() => proposal(token, "", Date.now()));
});

test("reader has no write path and requires a current, signed pin and matching evidence twice", async () => {
  const { pin, trust, evidence, signature } = example();
  const good = JSON.stringify(pin);
  let configured: string | undefined = good;
  const reader = operatorReader(() => configured);
  assert.deepEqual(Object.keys(reader), ["read"]);
  const read = (after: string | undefined) =>
    withLatest(
      reader,
      trust,
      (id) => {
        assert.equal(id, pin.cutoffId);
        return Effect.succeed(evidence);
      },
      () =>
        Effect.sync(() => {
          configured = after;
          return 42;
        })
    );
  assert.equal(await run(read(good)), 42);
  for (const bad of [
    undefined,
    "",
    pin.cutoffId,
    "pending",
    "{}",
    JSON.stringify({ ...pin, signature: "a".repeat(128) }),
    JSON.stringify({ ...pin, cutoffId: "bad" }),
  ]) {
    configured = bad;
    assert.equal(
      Effect.runSync(Effect.flip(read(bad)))._tag,
      "HourlyUnavailable"
    );
    configured = good;
    Effect.runSync(Effect.flip(read(bad)));
  }
  for (const capturedAtMs of [
    pin.capturedAtMs - hour,
    pin.capturedAtMs + hour,
    pin.capturedAtMs + 1,
  ]) {
    const changed = { ...pin, capturedAtMs };
    configured = JSON.stringify({
      ...changed,
      signature: signature(pinMessage(token.pool, changed)),
    });
    Effect.runSync(Effect.flip(read(configured)));
  }
  configured = good;
  const other = example();
  await run(
    Effect.flip(
      withLatest(
        reader,
        trust,
        () => Effect.succeed(other.evidence),
        () => Effect.succeed(1)
      )
    )
  );
  await run(
    Effect.flip(
      withLatest(
        reader,
        { ...trust, pool: "wrong" },
        () => Effect.succeed(evidence),
        () => Effect.succeed(1)
      )
    )
  );
});

test("a reset names the halted id and cannot double as a new acknowledgement", () => {
  const { dir, file, pending, arm } = example();
  arm();
  assert.equal(acknowledged(dir, pending, "reset"), false);
  writeFileSync(file("reset"), "f".repeat(64), { mode: 0o600 });
  assert.equal(acknowledged(dir, pending, "reset"), false);
  writeFileSync(file("reset"), pending.cutoffId);
  assert.equal(acknowledged(dir, pending, "reset"), true);
  assert.equal(
    acknowledged(dir, proposal(token, pending.cutoffId, Date.now())),
    false
  );
});

test("a delayed publication cannot outlive its authorization", async () => {
  const { pending, pins, pin, arm, published } = example();
  arm();
  await run(pins.reserve(pending));
  await run(Effect.flip(pins.publish(pending, pin, () => false)));
  assert.equal(published(), undefined);
});
