/* oxlint-disable max-classes-per-file -- each service a test shares is a class. */
// Effect's in-process core inside a served worker: state held in the worker's layer is shared by
// its invocations and nobody else; `Random`, `Graph` and `ExecutionPlan` run in a handler as they
// do anywhere.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  Context,
  Deferred,
  Effect,
  ExecutionPlan,
  Fiber,
  Graph,
  Layer,
  Match,
  Random,
  Ref,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect";
import type { WideEvent } from "evlog";
import { call, defineFunction, implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { until } from "./support/wait.ts";

const run = async <A, E>(
  worker: Layer.Layer<IIIWorker, unknown>,
  program: Effect.Effect<A, E, IIIWorker>
) => await Effect.runPromise(program.pipe(Effect.provide(worker)));

class Shared extends Context.Service<
  Shared,
  {
    readonly count: Ref.Ref<number>;
    readonly changes: SubscriptionRef.SubscriptionRef<number>;
    readonly gate: Deferred.Deferred<string>;
  }
>()("in-process/Shared") {}

const bump = defineFunction({
  description: "Adds one to the worker's counter.",
  id: "core::bump",
  input: Schema.Struct({}),
  output: Schema.Struct({ count: Schema.Int }),
});

const wait = defineFunction({
  description: "Waits for another invocation to open the gate.",
  id: "core::wait",
  input: Schema.Struct({}),
  output: Schema.Struct({ word: Schema.String }),
});

const open = defineFunction({
  description: "Opens the gate.",
  id: "core::open",
  input: Schema.Struct({ word: Schema.String }),
  output: Schema.Struct({ opened: Schema.Boolean }),
});

await test("Ref, SubscriptionRef and Deferred in the worker's layer are shared by its invocations", async () => {
  const seen: number[] = [];
  const shared = Layer.effect(
    Shared,
    Effect.gen(function* makeShared() {
      const changes = yield* SubscriptionRef.make(0);
      // A watcher the worker runs for as long as it lives.
      yield* Effect.forkScoped(
        Stream.runForEach(SubscriptionRef.changes(changes), (value) =>
          Effect.sync(() => {
            seen.push(value);
          })
        )
      );
      return {
        changes,
        count: yield* Ref.make(0),
        gate: yield* Deferred.make<string>(),
      };
    })
  );
  const worker = serve(
    implement(bump, () =>
      Effect.gen(function* bumping() {
        const { changes, count } = yield* Shared;
        const next = yield* Ref.updateAndGet(count, (value) => value + 1);
        yield* SubscriptionRef.set(changes, next);
        return { count: next };
      })
    ),
    implement(wait, () =>
      Effect.gen(function* waiting() {
        const { gate } = yield* Shared;
        return { word: yield* Deferred.await(gate) };
      })
    ),
    implement(open, ({ word }) =>
      Effect.gen(function* opening() {
        const { gate } = yield* Shared;
        return { opened: yield* Deferred.succeed(gate, word) };
      })
    )
  ).pipe(Layer.provide(shared), Layer.provideMerge(testLayer()));
  await run(
    worker,
    Effect.gen(function* sharing() {
      const counts = yield* Effect.all(
        Array.from({ length: 10 }, () => call(bump, {})),
        { concurrency: "unbounded" }
      );
      assert.deepEqual(
        counts.map(({ count }) => count).toSorted((a, b) => a - b),
        [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
      );
      yield* until("the watcher saw the last change", () => seen.at(-1) === 10);
      // One invocation waits on what another one completes.
      const waiting = yield* Effect.forkChild(call(wait, {}));
      assert.deepEqual(yield* call(open, { word: "go" }), { opened: true });
      assert.deepEqual(yield* Fiber.join(waiting), { word: "go" });
    })
  );
});

const draw = defineFunction({
  description: "Three random integers.",
  id: "core::draw",
  input: Schema.Struct({ seeded: Schema.Boolean }),
  output: Schema.Struct({ numbers: Schema.Array(Schema.Int) }),
});

const three = Effect.all([
  Random.nextIntBetween(0, 1_000_000),
  Random.nextIntBetween(0, 1_000_000),
  Random.nextIntBetween(0, 1_000_000),
]);

await test("Random in a handler is the process's: a seed given in the handler repeats, a seed given to the worker runs on across invocations", async () => {
  const handler = implement(draw, ({ seeded }) =>
    Effect.gen(function* drawing() {
      const numbers = yield* seeded ? Random.withSeed(three, "replay") : three;
      return { numbers };
    })
  );
  const plain = serve(handler).pipe(Layer.provideMerge(testLayer()));
  const [a, b] = await run(
    plain,
    Effect.all([call(draw, { seeded: true }), call(draw, { seeded: true })])
  );
  assert.deepEqual(a, b, "seeded inside the handler: the same each time");

  // The worker's layer built under a seed: invocations share one generator.
  const seededWorker = await Effect.runPromise(
    Effect.all([
      call(draw, { seeded: false }),
      call(draw, { seeded: false }),
    ]).pipe(Effect.provide(plain), Random.withSeed("replay"))
  );
  assert.deepEqual(
    seededWorker[0],
    a,
    "the first invocation starts the seeded sequence"
  );
  assert.notDeepEqual(
    seededWorker[1],
    a,
    "the next one continues it rather than repeating"
  );
});

const plan = defineFunction({
  description:
    "Orders tasks by their dependencies and fetches through a fallback plan.",
  id: "core::plan",
  input: Schema.Struct({}),
  output: Schema.Struct({
    order: Schema.Array(Schema.String),
    via: Schema.String,
    kind: Schema.String,
  }),
});

class Endpoint extends Context.Service<Endpoint, { readonly url: string }>()(
  "in-process/Endpoint"
) {}

await test("Graph, ExecutionPlan and Match run inside a handler, and its attempts show on the wide event only as logged", async () => {
  const events: WideEvent[] = [];
  const attempts: string[] = [];
  const fetchVia = Effect.gen(function* fetching() {
    const { url } = yield* Endpoint;
    attempts.push(url);
    yield* Effect.logInfo(`trying ${url}`);
    return url === "primary" ? yield* Effect.fail("unavailable") : url;
  });
  const fallback = ExecutionPlan.make(
    { attempts: 2, provide: Layer.succeed(Endpoint, { url: "primary" }) },
    { provide: Layer.succeed(Endpoint, { url: "secondary" }) }
  );
  const worker = serve(
    implement(plan, () =>
      Effect.gen(function* planning() {
        const tasks = Graph.directed<string, number>((graph) => {
          const build = Graph.addNode(graph, "build");
          const check = Graph.addNode(graph, "test");
          const ship = Graph.addNode(graph, "ship");
          Graph.addEdge(graph, build, check, 1);
          Graph.addEdge(graph, check, ship, 1);
        });
        const order = [...Graph.values(Graph.topo(tasks))];
        const via = yield* Effect.withExecutionPlan(fetchVia, fallback).pipe(
          Effect.orDie
        );
        const kind = Match.value(order.length).pipe(
          Match.when(3, () => "three"),
          Match.orElse(() => "other")
        );
        return { kind, order, via };
      })
    )
  ).pipe(
    Layer.provideMerge(
      testLayer({
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const result = await run(worker, call(plan, {}));
  assert.deepEqual(result, {
    kind: "three",
    order: ["build", "test", "ship"],
    via: "secondary",
  });
  assert.deepEqual(attempts, ["primary", "primary", "secondary"]);
  const logged = JSON.stringify(events[0]?.requestLogs ?? []);
  assert.ok(
    logged.includes("trying primary") && logged.includes("trying secondary"),
    logged
  );
});
