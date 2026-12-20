import assert from "node:assert/strict";

import { Duration, Effect, Stream } from "effect";
import { ObserveRejection } from "iii-sdk";
import { test } from "vitest";

import { ObserveFailed } from "../src/failures.ts";
import { fromClient } from "../src/sdk-client.ts";
import { fakeSdk } from "./fake-sdk.ts";

test("a synchronous observer rejection fails acquisition with ObserveFailed", async () => {
  const worker = fromClient(
    {
      ...fakeSdk().client,
      observe: () => {
        throw new ObserveRejection(
          "OBSERVER_ID_CONFLICT",
          "observer id is held"
        );
      },
    },
    {
      name: "test-worker",
      reconnects: Stream.never,
      shutdownGrace: Duration.zero,
    }
  );
  const result = await Effect.runPromise(
    Effect.scoped(
      Effect.result(
        worker.observe({ function_id: "orders::created" }, "orders::refresh", {
          id: "fixed-id",
        })
      )
    )
  );
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof ObserveFailed);
  assert.equal(result.failure.code, "OBSERVER_ID_CONFLICT");
  assert.equal(result.failure.message, "observer id is held");
});
