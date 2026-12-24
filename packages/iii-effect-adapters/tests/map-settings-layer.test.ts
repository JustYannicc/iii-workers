// A layer that reads `Config` once, as the `layerConfig` of Effect's clients do, against the real
// settings layer and stand-ins for the configuration worker: it keeps the value it was built with,
// and a `LayerRef` refreshed from `settings.changes` rebuilds it.
import assert from "node:assert/strict";

import {
  Config,
  Context,
  Deferred,
  Effect,
  Exit,
  Layer,
  LayerRef,
  Schema,
  Stream,
} from "effect";
import {
  call,
  defineFunction,
  defineSettings,
  implement,
  serve,
} from "iii-effect";
import { test } from "vitest";

import * as ConfigView from "../src/config.ts";
import { testWorker } from "./support/test-worker.ts";
import { until } from "./support/wait.ts";

const settings = defineSettings({
  description: "One setting a client reads when it is built.",
  schema: Schema.Struct({
    holdMinutes: Schema.Int.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed(15))
    ),
  }),
});

const stored = { current: { holdMinutes: 20 } as unknown };
const ensure = defineFunction({
  description: "Stand-in.",
  id: "configuration::ensure",
  input: Schema.Struct({ id: Schema.String }),
  output: Schema.Struct({ action: Schema.String }),
  takesMore: "A stand-in reads only what its test needs.",
});
const get = defineFunction({
  description: "Stand-in.",
  id: "configuration::get",
  input: Schema.Struct({ id: Schema.String }),
  output: Schema.Struct({ id: Schema.String, value: Schema.Unknown }),
  takesMore: "A stand-in reads only what its test needs.",
});
const notify = defineFunction({
  description: "The settings' own reload target.",
  id: "test-worker::on-config-change",
  input: Schema.Struct({}),
  output: Schema.Unknown,
});
const configuration = serve(
  implement(ensure, () => Effect.succeed({ action: "preserved" })),
  implement(get, ({ id }) => Effect.sync(() => ({ id, value: stored.current })))
);

/** A client whose layer reads its `Config` when it is built, like `layerConfig`. */
class Client extends Context.Service<
  Client,
  { readonly holdMinutes: number }
>()("Client") {}
let builds = 0;
const clientLayer = Layer.effect(
  Client,
  Effect.gen(function* buildClient() {
    builds += 1;
    return { holdMinutes: yield* Config.Int("holdMinutes") };
  }).pipe(Effect.orDie)
);

const worker = ConfigView.layer(settings).pipe(
  Layer.provideMerge(settings.layer),
  Layer.provideMerge(configuration),
  Layer.provideMerge(testWorker())
);

test("a layer built from Config keeps its first value; a LayerRef refreshed on settings.changes follows the setting", async () => {
  const exit = await Effect.runPromiseExit(
    Effect.scoped(
      Effect.gen(function* buildOnceAndRefresh() {
        const direct = Effect.orDie(Config.Int("holdMinutes"));
        yield* until(
          "the stored setting",
          direct.pipe(Effect.map((n) => n === 20))
        );
        // Built once, after the stored value was read.
        const once = yield* Layer.build(clientLayer);
        const ref = yield* LayerRef.make(clientLayer, {
          // Kept between borrows: without it each borrow that ends drops the client.
          idleTimeToLive: "1 hour",
          preload: true,
        });
        // Rebuild on every change after the value it was built on; wait until the stream holds
        // that value, so the change below is not missed.
        const watching = yield* Deferred.make<undefined>();
        yield* settings.changes.pipe(
          Stream.tap(() => Deferred.succeed(watching, undefined)),
          Stream.drop(1),
          Stream.runForEach(() => ref.refresh),
          Effect.forkScoped
        );
        yield* Deferred.await(watching);
        const viaRef = Effect.scoped(
          ref.contextEffect.pipe(
            Effect.map((context) => Context.get(context, Client).holdMinutes)
          )
        );
        const before = {
          direct: yield* direct,
          once: Context.get(once, Client).holdMinutes,
          ref: yield* viaRef,
        };

        stored.current = { holdMinutes: 30 };
        yield* call(notify, {});
        yield* until(
          "the refreshed client",
          viaRef.pipe(Effect.map((n) => n === 30))
        );
        return {
          after: {
            direct: yield* direct,
            once: Context.get(once, Client).holdMinutes,
            ref: yield* viaRef,
          },
          before,
        };
      })
    ).pipe(Effect.provide(worker))
  );
  assert.ok(Exit.isSuccess(exit), String(Exit.isFailure(exit) && exit.cause));
  assert.deepEqual(exit.value, {
    after: { direct: 30, once: 20, ref: 30 },
    before: { direct: 20, once: 20, ref: 20 },
  });
  // One build for `once`, one at preload, one per refresh.
  assert.equal(builds, 3);
});
