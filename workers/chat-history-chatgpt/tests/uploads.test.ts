// What the worker says while it cannot observe the bucket exports are uploaded to.
import assert from "node:assert/strict";

import { Effect, Layer, Logger } from "effect";
import { TestClock } from "effect/testing";
import { ObserveFailed, testLayer } from "iii-effect";
import { test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import { settings } from "../src/settings.ts";
import { uploads } from "../src/uploads.ts";

test("a bucket that cannot be observed is said once over every try, and once when it can", async () => {
  const lines: string[] = [];
  const said = Logger.make(({ logLevel, message }) => {
    lines.push(`${logLevel}: ${String(message)}`);
  });
  let away = true;
  let tries = 0;
  const worker = uploads.pipe(
    Layer.provide(
      settings.of({
        batchSize: 50,
        bucket: "exports",
        importOnUpload: true,
        prefix: "",
      })
    ),
    Layer.provide(
      testLayer({
        name: manifest.name,
        refuseObserver: () => {
          tries += 1;
          return away
            ? new ObserveFailed({
                code: "function_not_found",
                message: "storage is away",
              })
            : undefined;
        },
      })
    ),
    Layer.provideMerge(Layer.merge(TestClock.layer(), Logger.layer([said])))
  );
  await Effect.runPromise(
    Effect.gen(function* comesBack() {
      for (const _ of [1, 2, 3, 4]) {
        yield* TestClock.adjust("1 minute");
      }
      assert.ok(tries >= 4, `tried ${tries} times`);
      assert.deepEqual(lines, [
        "Warn: observing uploads to exports failed: ObserveFailed",
      ]);
      away = false;
      yield* TestClock.adjust("1 minute");
    }).pipe(Effect.provide(worker), Effect.scoped)
  );
  assert.deepEqual(lines.slice(1), [
    "Info: observing uploads to exports works again",
  ]);
});
