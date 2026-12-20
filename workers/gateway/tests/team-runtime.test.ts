import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect, Layer, Logger, References } from "effect";
import { testLayer } from "iii-effect";
import { test } from "vitest";

import {
  admissionStatus,
  managedExclusions,
  managedLayer,
  statusHolder,
  stopOnFault,
} from "../src/team/runtime.ts";

const yes = async () => await Promise.resolve(true);
const no = async () => await Promise.resolve(false);

test("readiness cannot survive a fault or drain during a dependency check", async () => {
  const status = statusHolder();
  const ledger = { healthy: false };
  let stopped = false;
  const runtime = { isStopped: () => stopped };
  const probe = async (ready = yes, access = yes) =>
    await admissionStatus(status, runtime, ledger, ready, access);
  assert.equal(await status.probe(), "starting");
  assert.equal(await probe(), "ledger_unavailable");
  ledger.healthy = true;
  assert.equal(await probe(no), "starting");
  assert.equal(await probe(yes, no), "access_unavailable");
  assert.equal(await probe(), undefined);
  assert.equal(
    await probe(
      async () => {
        status.draining = true;
        return await yes();
      },
      async () => await Promise.reject(new Error("unexpected Access check"))
    ),
    "draining"
  );
  status.draining = false;
  assert.equal(
    await probe(yes, async () => {
      stopped = true;
      return await yes();
    }),
    "stopped"
  );
});

test("only the first fault logs its phase without caller or lease annotations", async () => {
  let stopped = false;
  const owner = randomUUID();
  const generation = 753_921;
  const logs: string[] = [];
  const messages: string[] = [];
  await Effect.runPromise(
    Effect.gen(function* faults() {
      const fault = stopOnFault(
        {
          fault: Effect.sync(() => {
            stopped = true;
          }),
          isStopped: () => stopped,
        },
        yield* References.CurrentLoggers
      );
      yield* fault("admission_unknown");
      yield* fault("settlement_failed");
    }).pipe(
      Effect.annotateLogs({ owner, generation }),
      Effect.withLogSpan(owner),
      Effect.provide(
        Logger.layer([
          Logger.make(({ message, fiber }) => {
            messages.push(JSON.stringify(message));
            logs.push(
              JSON.stringify([
                message,
                fiber.getRef(References.CurrentLogAnnotations),
                fiber.getRef(References.CurrentLogSpans),
              ])
            );
          }),
        ])
      )
    )
  );
  assert.equal(stopped, true);
  assert.equal(messages.length, 1);
  assert.match(messages[0] ?? "", /admission_unknown/u);
  assert.ok(!JSON.stringify(logs).includes(owner));
  assert.ok(!JSON.stringify(logs).includes(String(generation)));
});

test("a failed managed startup never opens the door or exposes configuration", async () => {
  const canary = randomUUID();
  let opened = false;
  const status = statusHolder();
  const layer = managedLayer(
    () => {
      throw new Error(canary);
    },
    () => {
      opened = true;
      throw new Error(canary);
    },
    status
  );
  const error = await Effect.runPromise(
    Layer.build(layer).pipe(
      Effect.scoped,
      Effect.flip,
      Effect.provide(testLayer())
    )
  );
  assert.equal(error._tag, "TeamUnavailable");
  assert.ok(!JSON.stringify(error).includes(canary));
  assert.equal(opened, false);
  assert.equal(await status.probe(), "starting");
});

test("startup refuses mismatched journal pools and route generations before any SQL", async () => {
  const token = { pool: randomUUID(), generation: 3, owner: randomUUID() };
  await Effect.runPromise(
    Effect.gen(function* startup() {
      yield* managedExclusions(token, {
        pool: token.pool,
        generation: token.generation,
      });
      for (const options of [
        { pool: randomUUID(), generation: token.generation },
        { pool: token.pool, generation: token.generation + 1 },
      ]) {
        const failure = yield* Effect.flip(managedExclusions(token, options));
        assert.equal(failure._tag, "TeamUnavailable");
      }
    })
  );
});
