import assert from "node:assert/strict";

import { Effect, Layer, Queue, Schema } from "effect";
import { call, serve, testLayer } from "iii-effect";
import { memoryState } from "iii-effect/state";
import { test, vi } from "vitest";

import { deliveryStatus, statusChanged } from "../src/contracts.ts";
import { drain, enqueue, report, statusLive } from "../src/outbox.ts";
import { dismiss } from "../src/receipts.ts";
import { statusChangedLive, statusUpdates } from "../src/status-change.ts";

const refuse = () => Effect.succeed({ kind: "refused" as const });
const swap = Schema.decodeUnknownSync(
  Schema.Struct({ swapped: Schema.Boolean })
);

test.each([
  ["chat", false],
  ["ntfy", true],
])(
  "in %s mode the status says whether notices go to the device",
  async (backend, device) => {
    vi.stubEnv("NOTIFY_BACKEND", backend);
    const state = memoryState();
    try {
      const result = await Effect.runPromise(
        call(deliveryStatus, {}).pipe(
          Effect.provide(
            serve(statusLive).pipe(
              Layer.provideMerge(
                testLayer({
                  name: "notify",
                  state: (id, input) =>
                    state(id.replace(/^notify::state::/u, "state::"), input),
                })
              )
            )
          )
        )
      );
      assert.equal(result.retrying, 0);
      assert.equal(result.device, device);
    } finally {
      vi.unstubAllEnvs();
    }
  }
);

test("private counts reflect refusals, withdrawals and recovery, without payloads or idle repeats", async () => {
  const state = memoryState();
  let unavailable = false;
  const events = await Effect.runPromise(Queue.unbounded<unknown>());
  const engine = testLayer({
    name: "notify",
    observed: (id) => id === statusChanged.id,
    intercept: (made, proceed) =>
      made.functionId === statusChanged.id
        ? Queue.offer(events, made.payload).pipe(Effect.andThen(proceed))
        : proceed,
    state: (id, input) => {
      if (unavailable && id === "notify::state::list") {
        return { value: null };
      }
      const answer = state(id.replace(/^notify::state::/u, "state::"), input);
      if (id === "notify::state::compare-and-set" && answer) {
        return { value: { ...swap(answer.value), durable: true } };
      }
      return answer;
    },
  });
  const services = Layer.merge(
    serve(statusChangedLive),
    statusUpdates(report)
  ).pipe(Layer.provideMerge(engine));
  const notice = {
    title: "Approval requested",
    body: "Open Inbox in the console to review what is waiting.",
    deliveryId: "private",
  };
  const empty = {
    pending: 0,
    retrying: 0,
    unknown: 0,
    expired: 0,
    storageFailure: false,
  };
  await Effect.runPromise(
    Effect.gen(function* changes() {
      yield* enqueue("inbox", notice, refuse).pipe(Effect.flip);
      assert.deepEqual(yield* Queue.take(events), { ...empty, pending: 1 });
      yield* drain(refuse);
      yield* dismiss("inbox", notice.deliveryId);
      assert.deepEqual(yield* Queue.take(events), empty);
      yield* enqueue(
        "disk-warning",
        { ...notice, title: "Disk", body: "Private disk details" },
        refuse
      ).pipe(Effect.flip);
      assert.deepEqual(yield* Queue.take(events), {
        ...empty,
        pending: 1,
        retrying: 1,
      });
      unavailable = true;
      yield* drain(refuse).pipe(Effect.flip);
      assert.deepEqual(yield* Queue.take(events), {
        ...empty,
        pending: 1,
        retrying: 1,
        storageFailure: true,
      });
      unavailable = false;
      yield* drain(refuse);
      assert.deepEqual(yield* Queue.take(events), {
        ...empty,
        pending: 1,
        retrying: 1,
      });
    }).pipe(Effect.provide(services), Effect.timeout("3 seconds"))
  );
});
