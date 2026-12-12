// The name gate inside `layer()`, with the real SDK against the engine stand-in: the layer waits
// for the name at start, reads what it needs of the SDK client, holds a call made after a
// reconnect until the engine lists the name again, and tells the engine's logs when it gives up.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Fiber, Layer, Option } from "effect";
import { registerWorker } from "iii-sdk";

import { sdkInternalsOf } from "../src/connection-name.ts";
import { layer, waitFor } from "../src/index.ts";
import { IIIWorker } from "../src/service.ts";
import { engineStandIn } from "./engine-stand-in.ts";
import type { StandInOptions } from "./engine-stand-in.ts";

const workerLayer = (url: string) =>
  layer({
    description: "The stand-in's worker.",
    name: "stand-in",
    shutdownGrace: 0,
    url,
    version: "0.0.1",
  });

const withStandIn = async <A>(
  options: StandInOptions,
  run: (
    engine: Awaited<ReturnType<typeof engineStandIn>>
  ) => Effect.Effect<A, unknown>
) => {
  const engine = await engineStandIn(options);
  try {
    return await Effect.runPromise(run(engine));
  } finally {
    await engine.close();
  }
};

await test("layer() is built only once the engine lists the worker under its name", async () => {
  await withStandIn({}, (engine) =>
    Effect.scoped(
      Layer.build(workerLayer(engine.url)).pipe(
        Effect.andThen(
          Effect.sync(() => {
            assert.equal(engine.listed.at(-1), "stand-in");
          })
        )
      )
    )
  );
});

await test("the SDK client keeps the connection count and worker id the gate reads", async () => {
  await withStandIn({}, (engine) =>
    Effect.gen(function* readInternals() {
      const client = registerWorker(engine.url, { workerName: "reader" });
      yield* waitFor("the SDK has its worker id", () =>
        Option.exists(
          sdkInternalsOf(client),
          ({ workerId }) => workerId !== undefined
        )
      );
      const internals = Option.getOrThrow(sdkInternalsOf(client));
      assert.ok(Number.isInteger(internals.connectionEpoch));
      assert.ok(internals.connectionEpoch >= 1);
      assert.equal(internals.workerId, "worker-1");
      yield* Effect.promise(async () => {
        await client.shutdown();
      });
    })
  );
});

await test("after a reconnect, a call waits until the engine lists the name again", async () => {
  await withStandIn({ withholdName: true }, (engine) =>
    Effect.scoped(
      Effect.gen(function* reconnect() {
        const building = yield* Effect.forkChild(
          Layer.build(workerLayer(engine.url))
        );
        yield* Effect.promise(async () => {
          await engine.when(() => engine.listed.length > 0);
        });
        engine.releaseName();
        const context = yield* Fiber.join(building);

        engine.drop();
        yield* Effect.promise(async () => {
          await engine.when(() => engine.connections() === 2, 10_000);
        });
        const listsBefore = engine.listed.length;
        const call = yield* Effect.forkChild(
          IIIWorker.use((iii) =>
            iii.invoke({
              dispatch: undefined,
              functionId: "stand-in::other",
              metadata: undefined,
              namespace: undefined,
              payload: {},
              timeout: undefined,
            })
          ).pipe(Effect.provide(context))
        );
        yield* Effect.promise(async () => {
          await engine.when(() => engine.listed.length > listsBefore + 1);
        });
        assert.ok(
          !engine.called.includes("stand-in::other"),
          "the call waits for the new connection's name"
        );
        engine.releaseName();
        yield* Fiber.join(call);
        assert.ok(engine.called.includes("stand-in::other"));
      })
    )
  );
});

await test("a refused list is a wide event in the engine's logs, coded iii.name_gate", async () => {
  await withStandIn({ refuseList: true }, (engine) =>
    Effect.scoped(
      Layer.build(workerLayer(engine.url)).pipe(
        Effect.andThen(
          Effect.promise(async () => {
            await engine.when(() =>
              engine.logs.some(({ payload }) =>
                JSON.stringify(payload).includes('"iii.name_gate":"refused"')
              )
            );
          })
        )
      )
    )
  );
});
