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
const away = () =>
  Effect.fail(
    new AiError.AiError({
      method: "generateObject",
      module: "LanguageModel",
      reason: new AiError.InternalProviderError({ description: "away" }),
    })
  );

const item: Item = {
  audio: "",
  createdAt: 1,
  id,
  source: "mac",
  text: "Plan the Alpine route for the long weekend in June",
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
    enabled: () => Effect.Effect<boolean> = () => Effect.succeed(true),
    retryKey = "model-a"
  ) => {
    await run(titleOne(current, generate, enabled, retryKey));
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
    return away();
  };

  await one(initial, unavailable);
  const afterFailure = records.get(id);
  assert.ok(afterFailure);
  assert.equal(afterFailure.titleAttempts, 0);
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
  assert.equal(records.get(id)?.titleFailures, undefined);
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
    await one(current, () => Effect.fail(answer));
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

test("an active persisted lease prevents another pass from calling the model", async () => {
  const { records, one } = await setup();
  const initial = records.get(id);
  assert.ok(initial);
  const leased = { ...initial, titleLeaseUntil: Date.now() + 60_000 };
  records.set(id, leased);
  let calls = 0;
  await one(leased, () => {
    calls += 1;
    return Effect.succeed("should not run");
  });
  await one(records.get(id) ?? leased, () => {
    calls += 1;
    return Effect.succeed("should not run");
  });
  assert.equal(calls, 0);
  assert.equal(records.get(id)?.titleLeaseUntil, leased.titleLeaseUntil);
});

test("title storage failure spends its answer, backs off and a new model tries once more", async () => {
  const { records, one, storage } = await setup();
  const initial = records.get(id);
  assert.ok(initial);
  storage.failing.puts = true;
  await one(initial, () => Effect.succeed("Alpine route plan"));
  storage.failing.puts = false;

  const backedOff = records.get(id);
  assert.ok(backedOff);
  assert.equal(backedOff.title, undefined);
  assert.equal(backedOff.titleAttempts, 1);
  assert.equal(backedOff.titleFailures, 1);
  assert.equal(backedOff.titleRetryKey, "model-a");
  assert.ok((backedOff.titleRetryAt ?? 0) > Date.now());

  let calls = 0;
  await one(backedOff, () => {
    calls += 1;
    return Effect.succeed("Alpine route plan");
  });
  assert.equal(calls, 0);

  await one(
    backedOff,
    () => {
      calls += 1;
      return Effect.succeed("Alpine route plan");
    },
    () => Effect.succeed(true),
    "model-b"
  );
  assert.equal(calls, 1);
  assert.ok(records.get(id)?.title);
  assert.equal(records.get(id)?.titleFailures, undefined);
  assert.equal(records.get(id)?.titleRetryAt, undefined);
  assert.equal(records.get(id)?.titleRetryKey, undefined);
});

test("a request without a known end counts and backs off", async () => {
  const { records, one } = await setup();
  const initial = records.get(id);
  assert.ok(initial);

  await one(initial, () => Effect.die(new Error("adapter defect")));

  const failed = records.get(id);
  assert.ok(failed);
  assert.equal(failed.titleAttempts, 1);
  assert.equal(failed.titleFailures, 1);
  assert.equal(failed.titleRetryKey, "model-a");
  assert.ok((failed.titleRetryAt ?? 0) > Date.now());
  assert.equal(failed.titleLeaseUntil, undefined);

  const due = { ...failed, titleRetryAt: 0 };
  records.set(id, due);
  await one(due, () => Effect.fail(new Cause.TimeoutError()));
  assert.equal(records.get(id)?.titleAttempts, 2);
});

test("a new settings key resets the operational delay after another outage", async () => {
  const { records, one } = await setup();
  const initial = records.get(id);
  assert.ok(initial);
  const unavailable = away;

  await one(initial, unavailable, () => Effect.succeed(true), "model-a");
  const first = records.get(id);
  assert.ok(first);
  assert.equal(first.titleFailures, 1);
  assert.equal(first.titleRetryKey, "model-a");

  await one(first, unavailable, () => Effect.succeed(true), "model-b");
  const second = records.get(id);
  assert.ok(second);
  assert.equal(second.titleFailures, 1);
  assert.equal(second.titleRetryKey, "model-b");
  assert.ok((second.titleRetryAt ?? 0) >= Date.now() + 15 * 60_000 - 1000);
  assert.ok((second.titleRetryAt ?? 0) <= Date.now() + 15 * 60_000 + 1000);
});
