// PubSub across workers as an event function and its observers, on the engine in III_URL: a source
// worker serves the event, subscribers observe it. Measured: every subscriber gets each event, a
// subscriber that fails is not tried again, one that is away misses what was published meanwhile,
// and one that comes back is not sent it later. Every observer leaves with its worker's scope; the
// script checks engine::observers::list for leftovers before it exits.
//   pnpm --filter iii-effect-adapters live live/map-pubsub.ts
import { Effect, Exit, Layer, Predicate, Schema, Scope } from "effect";
import type { Context } from "effect";
import {
  call,
  defineFunction,
  implement,
  layer,
  observe,
  serve,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";

const prefix = `effx-pubsub-${process.pid}`;

const changed = defineFunction({
  description: "The event: a record changed.",
  id: `${prefix}::changed`,
  input: Schema.Struct({ n: Schema.Int }),
  output: Schema.Struct({}),
});

const Observed = Schema.Struct({
  input: Schema.optionalKey(Schema.Struct({ n: Schema.Int })),
});

class Refused extends Schema.TaggedError<Refused>()("Refused", {
  n: Schema.Int,
}) {}

const subscriber = (name: string, fails: boolean) =>
  defineFunction({
    description: fails
      ? "A subscriber that fails every delivery."
      : "A subscriber that records every delivery.",
    error: Refused,
    id: `${prefix}-${name}::on-changed`,
    input: Observed,
    output: Schema.Struct({}),
  });

const seen: Record<string, number[]> = { a: [], b: [] };

const subscriberLayer = (name: "a" | "b", fails: boolean) => {
  const spec = subscriber(name, fails);
  const handler = implement(spec, ({ input }) =>
    Effect.gen(function* deliver() {
      const n = input?.n ?? -1;
      seen[name]?.push(n);
      if (fails) {
        return yield* new Refused({ n });
      }
      return {};
    })
  );
  // Served before it observes, so the first event finds the function.
  return Layer.effectDiscard(
    observe({ capture: ["input"], function_id: changed.id }, spec.id)
  ).pipe(
    Layer.provideMerge(serve(handler)),
    Layer.provideMerge(
      layer({
        description: "Throwaway subscriber measuring pub/sub.",
        name: `${prefix}-${name}`,
        version: "0.0.0-live",
      })
    )
  );
};

const sourceLayer = serve(implement(changed, () => Effect.succeed({}))).pipe(
  Layer.provideMerge(
    layer({
      description: "Throwaway source measuring pub/sub.",
      name: prefix,
      version: "0.0.0-live",
    })
  )
);

const observersList = defineFunction({
  description: "Every observer on the engine.",
  id: "engine::observers::list",
  input: Schema.Struct({}),
  output: Schema.Struct({ observers: Schema.Array(Schema.Json) }),
});

const failed: string[] = [];
const check = (ok: boolean, line: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${line}`);
  if (!ok) {
    failed.push(line);
  }
};

const start = <A, E>(built: Layer.Layer<A, E>) =>
  Effect.gen(function* startWorker() {
    const scope = yield* Scope.make();
    const context: Context.Context<A> = yield* Layer.buildWithScope(
      built,
      scope
    );
    return { context, scope };
  });

const publish = (
  source: Context.Context<IIIWorker>,
  numbers: readonly number[]
) =>
  Effect.forEach(
    numbers,
    (n) => Effect.provideContext(call(changed, { n }), source),
    { discard: true }
  );

const waitUntil = (what: string, condition: () => boolean) =>
  Effect.gen(function* waiting() {
    const started = Date.now();
    while (!condition() && Date.now() - started < 15_000) {
      yield* Effect.sleep("50 millis");
    }
    if (!condition()) {
      return yield* Effect.die(new Error(`waited 15 s for ${what}`));
    }
  });

const ours = (observer: unknown) => {
  const target = Predicate.hasProperty(observer, "target")
    ? observer.target
    : undefined;
  const id = Predicate.hasProperty(target, "function_id")
    ? String(target.function_id)
    : "";
  return id.startsWith(prefix);
};

const program = Effect.gen(function* pubsub() {
  const source = yield* start(sourceLayer);
  const a = yield* start(subscriberLayer("a", false));
  const b = yield* start(subscriberLayer("b", true));

  // 1. Every subscriber gets each event; a failed delivery is not tried again.
  yield* publish(source.context, [1, 2, 3, 4, 5]);
  yield* waitUntil(
    "a and b to see 5",
    () => seen.a?.length === 5 && seen.b?.length === 5
  );
  yield* Effect.sleep("3 seconds");
  check(
    seen.b?.length === 5,
    `b failed every delivery and was sent each once: ${JSON.stringify(seen.b)} (no retry after 3 s)`
  );
  check(
    seen.a?.length === 5,
    `a got each event once, in this order: ${JSON.stringify(seen.a)}`
  );

  // 2. A subscriber that is away misses what is published meanwhile, and is not sent it later.
  yield* Scope.close(a.scope, Exit.void);
  yield* publish(source.context, [6, 7, 8]);
  const back = yield* start(subscriberLayer("a", false));
  yield* publish(source.context, [9]);
  yield* waitUntil("a to see 9", () => seen.a?.includes(9) === true);
  yield* Effect.sleep("3 seconds");
  check(
    [6, 7, 8].every((n) => seen.a?.includes(n) !== true),
    `a away during 6, 7, 8 and back for 9 saw: ${JSON.stringify(seen.a)}`
  );

  // 3. An event nobody observes is gone.
  yield* Scope.close(back.scope, Exit.void);
  yield* Scope.close(b.scope, Exit.void);
  yield* publish(source.context, [10]);
  const late = yield* start(subscriberLayer("a", false));
  yield* Effect.sleep("3 seconds");
  check(
    seen.a?.includes(10) !== true,
    `10, published with no subscriber, never reached the subscriber that came after: ${JSON.stringify(seen.a)}`
  );
  yield* Scope.close(late.scope, Exit.void);
  yield* Scope.close(source.scope, Exit.void);

  // Nothing left behind.
  const reader = yield* start(
    layer({
      description: "Throwaway reader checking for leftovers.",
      name: `${prefix}-check`,
      version: "0.0.0-live",
    })
  );
  yield* Effect.sleep("1 second");
  const { observers } = yield* Effect.provideContext(
    call(observersList, {}),
    reader.context
  );
  check(
    observers.filter(ours).length === 0,
    `observers of this run left on the engine: ${observers.filter(ours).length}`
  );
  yield* Scope.close(reader.scope, Exit.void);
});

const exit = await Effect.runPromiseExit(program);
if (Exit.isFailure(exit)) {
  console.error(exit.cause);
  failed.push("the script failed");
}
console.log(
  failed.length === 0 ? "all checks passed" : `${failed.length} failed`
);
process.exit(failed.length === 0 ? 0 : 1);
