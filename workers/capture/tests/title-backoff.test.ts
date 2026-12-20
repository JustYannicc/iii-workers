import assert from "node:assert/strict";

import { Cause, Effect } from "effect";
import * as AiError from "effect/ai/AiError";
import type { IIIWorker } from "iii-effect";
import { onTestFinished, test } from "vitest";

import type { Item } from "../src/contracts.ts";
import type { TitleGenerationError } from "../src/enrichment.ts";
import { rememberTranscript, titleOne } from "../src/enrichment.ts";
import { refOf } from "../src/store-objects.ts";
import type { CaptureRecord } from "../src/store-record.ts";
import { save } from "../src/store.ts";
import { storageServer, storeWorld } from "./store-stand-ins.ts";

const id = "a663f77c-e6e2-4c33-8e19-a11b82168c99";
const item: Item = {
  audio: "",
  createdAt: 1,
  id,
  source: "mac",
  text: "Plan the Alpine route",
};

const setup = async () => {
  const storage = await storageServer();
  onTestFinished(storage.close);
  const world = storeWorld(storage.base, storage.objects);
  const run = async <A, E>(job: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(job.pipe(Effect.provide(world.layer)));
  await run(save(item, undefined));
  const one = async (
    current: CaptureRecord,
    generate: (context: string) => Effect.Effect<string, TitleGenerationError>,
    enabled: () => Effect.Effect<boolean> = () => Effect.succeed(true)
  ) => {
    await run(titleOne(current, generate, enabled));
  };
  return { ...world, one, run, storage };
};

test("provider failures back off without using an answer attempt and can recover", async () => {
  const { one, records } = await setup();
  const initial = records.get(id);
  assert.ok(initial);
  let calls = 0;
  const unavailable = () => {
    calls += 1;
    return Effect.fail(new Cause.TimeoutError());
  };

  await assert.rejects(one(initial, unavailable));
  const afterFailure = records.get(id);
  assert.ok(afterFailure);
  assert.equal(afterFailure.titleAttempts, undefined);
  assert.equal(afterFailure.titleFailures, 1);
  assert.ok((afterFailure.titleRetryAt ?? 0) > Date.now());
  assert.equal(afterFailure.titleLeaseUntil, undefined);

  await one(afterFailure, unavailable);
  assert.equal(calls, 1);

  const retried = { ...afterFailure, titleRetryAt: 0 };
  records.set(id, retried);
  await one(retried, () => {
    calls += 1;
    return Effect.succeed("Alpine route plan");
  });
  assert.equal(calls, 2);
  assert.equal(records.get(id)?.titleFailures, 0);
  assert.equal(records.get(id)?.titleRetryAt, undefined);
  assert.equal(records.get(id)?.titleLeaseUntil, undefined);
  assert.ok(records.get(id)?.title);
});

test("settings are rechecked immediately before a durable model lease", async () => {
  const { records, one } = await setup();
  const initial = records.get(id);
  assert.ok(initial);
  let calls = 0;
  await one(
    initial,
    () => {
      calls += 1;
      return Effect.succeed("Alpine route plan");
    },
    () => Effect.succeed(false)
  );
  assert.equal(calls, 0);
  assert.equal(records.get(id)?.titleLeaseUntil, undefined);
  assert.equal(records.get(id)?.titleAttempts, undefined);
  assert.equal(records.get(id)?.titleFailures, undefined);
});

test("malformed JSON, wrong type and invalid titles consume answer attempts", async () => {
  const { records, one } = await setup();
  const reject = async (
    reason: AiError.StructuredOutputError | AiError.InvalidOutputError
  ) => {
    const current = records.get(id);
    assert.ok(current);
    const answer = new AiError.AiError({
      method: "generateObject",
      module: "LanguageModel",
      reason,
    });
    await assert.rejects(one(current, () => Effect.fail(answer)));
  };
  await reject(
    new AiError.StructuredOutputError({
      description: "expected JSON",
      responseText: "not JSON",
    })
  );
  await reject(
    new AiError.InvalidOutputError({ description: "title should be a string" })
  );
  assert.equal(records.get(id)?.titleAttempts, 2);
  assert.equal(records.get(id)?.titleFailures, 0);
  assert.equal(records.get(id)?.titleRetryAt, 0);
  const current = records.get(id);
  assert.ok(current);
  let calls = 0;
  await one(current, () => {
    calls += 1;
    return Effect.succeed("too late");
  });
  assert.equal(calls, 0);
});

test("a setting disabled while the lease is reserved prevents the router call", async () => {
  const { records, one } = await setup();
  const initial = records.get(id);
  assert.ok(initial);
  let checks = 0;
  let calls = 0;
  await one(
    initial,
    () => {
      calls += 1;
      return Effect.succeed("Alpine route plan");
    },
    () => {
      checks += 1;
      return Effect.succeed(checks < 2);
    }
  );
  assert.equal(checks, 2);
  assert.equal(calls, 0);
  assert.equal(records.get(id)?.titleLeaseUntil, undefined);
  assert.equal(records.get(id)?.titleFailures, undefined);
  assert.equal(records.get(id)?.titleAttempts, undefined);
});

test("two concurrent title passes reserve only one model call", async () => {
  const { records, one } = await setup();
  const initial = records.get(id);
  assert.ok(initial);
  let calls = 0;
  const generate = () => {
    calls += 1;
    return Effect.sleep("30 millis").pipe(Effect.as("Alpine route plan"));
  };
  await Promise.all([one(initial, generate), one(initial, generate)]);
  assert.equal(calls, 1);
  assert.ok(records.get(id)?.title);
});

test("a new transcript clears a failed title backoff and removes the old title object", async () => {
  const storage = await storageServer();
  onTestFinished(storage.close);
  const world = storeWorld(storage.base, storage.objects);
  const run = async <A, E>(job: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(job.pipe(Effect.provide(world.layer)));
  const voice: Item = { ...item, audio: "wav" };
  await run(save(voice, new Uint8Array([1])));
  const before = world.records.get(id);
  assert.ok(before);
  const titleBytes = Buffer.from("Old title");
  const title = refOf(`${id}/title`, "text", titleBytes);
  storage.objects.set(title.key, titleBytes);
  const stale = {
    ...before,
    title,
    titleFailures: 2,
    titleRetryAt: Date.now() + 10_000,
  };
  world.records.set(id, stale);

  await run(rememberTranscript(id, "A new route description"));
  const updated = world.records.get(id);
  assert.ok(updated);
  assert.equal(updated.title, undefined);
  assert.equal(updated.titleFailures, undefined);
  assert.equal(updated.titleRetryAt, undefined);
  assert.equal(updated.titleAttempts, undefined);
  assert.equal(storage.objects.has(title.key), false);
  assert.ok(updated.transcript);
});
