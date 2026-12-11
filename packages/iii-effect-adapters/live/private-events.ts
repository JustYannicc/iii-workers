// Who may call an event's functions, on the engine in III_URL: a source worker serves an event
// with changes() (the event private, its poll internal) and raises it; an outside worker observes
// the event and also calls both functions directly. Prints what the engine answered each. Seen on
// iii 0.27.1: the source's raise reaches the observer; the outsider's call of the event is refused
// with FORBIDDEN ("private: only the worker that hosts it calls it"); its call of the poll runs
// (internal hides a function from lists, it does not refuse callers), which is why agent-guard
// denies `*::poll`.
//   pnpm --filter iii-effect-adapters live live/private-events.ts
import { Effect, Exit, Layer, Schema, Scope } from "effect";
import type { Context } from "effect";
import {
  call,
  defineFunction,
  implement,
  layer,
  observe,
  serve,
} from "iii-effect";

import { changes, pollId } from "../src/changes.ts";

const prefix = `effx-private-${process.pid}`;

const Change = Schema.Struct({ event_id: Schema.String });
const onChanged = defineFunction({
  description: "The event: something changed.",
  id: `${prefix}::on-changed`,
  input: Change,
  output: Change,
  private: true,
});

const events = changes({
  event: onChanged,
  every: Effect.succeed("1 hour"),
  poll: () => Effect.succeed({ changes: [], cursor: String(Date.now()) }),
});

const sourceLayer = events.layer.pipe(
  Layer.provideMerge(
    layer({
      description: "Throwaway source.",
      name: prefix,
      version: "0.0.0-live",
    })
  )
);

const received: string[] = [];
const subscriber = defineFunction({
  description: "Records each event it is sent.",
  id: `${prefix}-outside::on-changed`,
  input: Schema.Struct({ input: Schema.optionalKey(Change) }),
  output: Schema.Struct({}),
});
const outsideLayer = Layer.effectDiscard(
  observe({ capture: ["input"], function_id: onChanged.id }, subscriber.id)
).pipe(
  Layer.provideMerge(
    serve(
      implement(subscriber, ({ input }) =>
        Effect.sync(() => {
          received.push(input?.event_id ?? "?");
          return {};
        })
      )
    )
  ),
  Layer.provideMerge(
    layer({
      description: "Throwaway outsider.",
      name: `${prefix}-outside`,
      version: "0.0.0-live",
    })
  )
);

const start = <A, E>(built: Layer.Layer<A, E>) =>
  Effect.gen(function* startWorker() {
    const scope = yield* Scope.make();
    const context: Context.Context<A> = yield* Layer.buildWithScope(
      built,
      scope
    );
    return { context, scope };
  });

const answer = <A, E>(exit: Exit.Exit<A, E>) =>
  Exit.isSuccess(exit)
    ? `answered ${JSON.stringify(exit.value)}`
    : `failed: ${JSON.stringify(exit.cause)}`;

const program = Effect.gen(function* privateEvents() {
  const source = yield* start(sourceLayer);
  const outside = yield* start(outsideLayer);
  yield* Effect.sleep("2 seconds");

  // The source raises the event itself, through the engine, as its poll does.
  const raised = yield* Effect.provideContext(
    call(onChanged, { event_id: "a" }, { dispatch: "remote" }),
    source.context
  ).pipe(Effect.exit);
  yield* Effect.sleep("2 seconds");
  console.log(
    `source raises ${onChanged.id}: ${answer(raised)}; outsider received: ${JSON.stringify(received)}`
  );

  const direct = yield* Effect.provideContext(
    call(onChanged, { event_id: "forged" }, { dispatch: "remote" }),
    outside.context
  ).pipe(Effect.exit);
  console.log(`outsider calls ${onChanged.id}: ${answer(direct)}`);
  const poll = yield* Effect.provideContext(
    call(events.spec, {}),
    outside.context
  ).pipe(Effect.exit);
  // Without a state worker the poll fails on state::get, after it ran: the call was let through.
  console.log(`outsider calls ${pollId(onChanged.id)}: ${answer(poll)}`);
  yield* Effect.sleep("1 second");
  console.log(`outsider received in the end: ${JSON.stringify(received)}`);

  yield* Scope.close(outside.scope, Exit.void);
  yield* Scope.close(source.scope, Exit.void);
});

await Effect.runPromise(program);
process.exit(0);
