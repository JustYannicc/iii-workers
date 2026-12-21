import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, symlinkSync, writeFileSync } from "node:fs";

import { Effect, Logger } from "effect";
import { EvidenceRefused, quarter } from "ledger/contracts";
import {
  flushAndSealBudgetMs,
  settlementBudgetMs,
} from "ledger/request-lifetime";
import type { Evidence } from "pool-restore";
import { test } from "vitest";

import { due, issue, runSlot } from "../src/capture/issuer.ts";
import { signingKey } from "../src/capture/operator.ts";
import { unavailable } from "../src/capture/pin.ts";
import { messageFor } from "../src/capture/snapshot.ts";
import { example } from "./capture-fixture.ts";

const run = Effect.runPromise;
test("skip a busy fence before reservation, halt on uncertainty after it", async () => {
  const { pins, pending, arm } = example();
  assert.equal(
    due(pending.slot),
    pending.slot + settlementBudgetMs + flushAndSealBudgetMs
  );
  assert.equal(
    await run(runSlot(pins, () => Effect.fail(unavailable()))),
    false
  );
  arm();
  const halted = runSlot(pins, (writer) =>
    writer.reserve(pending).pipe(Effect.andThen(Effect.fail(unavailable())))
  );
  const result = await run(Effect.flip(halted));
  assert.equal(result._tag, "HourlyUnavailable");
});

test("after a lost reply retry only the same signed bytes and confirm before publication", async () => {
  const { request, arm, evidence, pin, file, published } = example();
  arm();
  const sent: Evidence[] = [];
  const put = (input: Evidence) => {
    assert.ok(existsSync(file("pending")));
    assert.equal(published(), undefined);
    sent.push(input);
    return sent.length === 1
      ? Effect.fail(unavailable())
      : Effect.succeed({ duplicate: true });
  };
  let stored = false;
  const confirmed = (input: Evidence) => {
    assert.deepEqual(input, evidence);
    assert.equal(published(), undefined);
    assert.equal(sent.length, 2);
    stored = true;
    return Effect.void;
  };
  await run(
    issue({ ...request, put, confirmed }, evidence.message, pin.capturedAtMs)
  );
  assert.equal(stored, true);
  assert.deepEqual(sent, [evidence, evidence]);
  assert.equal(published(), JSON.stringify(pin));
});

test.each([
  "before insert",
  "after insert",
  "conflict",
  "unconfirmed",
  "takeover",
  "lost generation",
  "lost reservation",
  "lost publication",
])("%s never releases an unconfirmed or stale pin", async (fault) => {
  const { request, arm, active, published, file, evidence, pin } = example();
  arm();
  const marker = randomUUID();
  const logs: string[] = [];
  let sends = 0;
  let checks = 0;
  const authorize = Effect.suspend(() => {
    checks += 1;
    return (fault === "lost generation" && checks === 4) ||
      (fault === "before insert" && checks === 2)
      ? Effect.fail({ _tag: "Failed", marker })
      : Effect.void;
  });
  const put = () => {
    sends += 1;
    if (fault === "conflict") {
      return Effect.fail(new EvidenceRefused({ reason: "conflict" }));
    }
    if (fault === "after insert") {
      return Effect.fail({ _tag: "Failed", marker });
    }
    if (fault === "takeover") {
      active.value = false;
    }
    return Effect.succeed({ duplicate: false });
  };
  const confirmed = () =>
    fault === "unconfirmed" ? Effect.die(new Error(marker)) : Effect.void;
  const pins = {
    reserve: (input: typeof request.pending) =>
      request.pins
        .reserve(input)
        .pipe(
          Effect.andThen(
            fault === "lost reservation"
              ? Effect.fail(unavailable())
              : Effect.void
          )
        ),
    publish:
      fault === "lost publication"
        ? () => Effect.fail(unavailable())
        : request.pins.publish,
  };
  const failure = await run(
    issue(
      { ...request, pins, authorize, put, confirmed },
      evidence.message,
      pin.capturedAtMs
    ).pipe(
      Effect.flip,
      Effect.provide(
        Logger.layer([
          Logger.make((entry) => {
            logs.push(JSON.stringify(entry.message));
          }),
        ])
      )
    )
  );
  assert.equal(failure._tag, "HourlyUnavailable");
  assert.deepEqual(logs, []);
  assert.ok(!JSON.stringify(failure).includes(marker));
  assert.ok(existsSync(file("pending")));
  assert.equal(published(), undefined);
  assert.equal(
    sends,
    { "before insert": 0, "lost reservation": 0, "after insert": 2 }[fault] ?? 1
  );
});

test("sign only complete, drained closed quarters and the configured coverage", () => {
  const { coverage, data, pending } = example();
  const { telemetry } = data;
  const { cutoffId } = pending;
  assert.throws(() =>
    messageFor(coverage, cutoffId, {
      ...data,
      telemetry: {
        ...telemetry,
        counts: { ...telemetry.counts, seals: 1 },
        seals: telemetry.seals.slice(1),
      },
    })
  );
  assert.throws(() =>
    messageFor(coverage, cutoffId, {
      ...data,
      telemetry: { ...telemetry, counts: { ...telemetry.counts, seals: 3 } },
    })
  );
  const outbox = {
    ...telemetry,
    counts: { ...telemetry.counts, outbox: 1 },
    deliveries: [
      {
        key: cutoffId,
        digest: cutoffId,
        state: "ready" as const,
        bucket: pending.slot - quarter,
      },
    ],
  };
  assert.throws(() =>
    messageFor(coverage, cutoffId, { ...data, telemetry: outbox })
  );
  assert.throws(() =>
    messageFor({ ...coverage, firstBucket: pending.slot }, cutoffId, data)
  );
});

test("private signing key rejects links, group and other access and malformed bytes", () => {
  const { file, request } = example();
  const key = file("key");
  writeFileSync(key, request.key.export({ format: "der", type: "pkcs8" }), {
    mode: 0o600,
  });
  assert.equal(signingKey(key).asymmetricKeyType, "ed25519");
  symlinkSync(key, file("link"));
  assert.throws(() => signingKey(file("link")));
  for (const mode of [0o640, 0o601]) {
    chmodSync(key, mode);
    assert.throws(() => signingKey(key));
  }
  chmodSync(key, 0o600);
  writeFileSync(key, randomUUID());
  assert.throws(() => signingKey(key));
});
