import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer, PubSub, Stream } from "effect";
import type { WideEvent } from "evlog";
import {
  call,
  serve,
  testLayer,
  viewFiles,
  viewReader,
  waitFor,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { BlankName, greet, shout, welcome } from "../src/contracts.ts";
import { greetLive, shoutLive, welcomeLive } from "../src/greet.ts";
import { settings } from "../src/settings.ts";

// Serve the worker's functions on a test worker, call them as another worker would, and read
// the wide events they leave.
const run = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>,
  greeting = "Hello"
) => {
  const events: WideEvent[] = [];
  const worker = serve(greetLive, welcomeLive, shoutLive).pipe(
    Layer.provide(settings.of({ greeting, model: "" })),
    Layer.provide(viewFiles(new URL("../views/", import.meta.url))),
    Layer.provideMerge(
      testLayer({
        name: manifest.name,
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const result = await Effect.runPromise(
    Effect.result(effect).pipe(Effect.provide(worker))
  );
  return { events, result };
};

await test("greets the given name and records it on the wide event", async () => {
  const { events, result } = await run(call(greet, { name: "Ada" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { message: "Hello, Ada" });
  assert.deepEqual(events[0]?.greeting, { name: "Ada", word: "Hello" });
});

await test("greets with the greeting word from the settings", async () => {
  const { result } = await run(call(greet, { name: "Ada" }), "Hi");
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { message: "Hi, Ada" });
});

await test("fails with BlankName for a blank name", async () => {
  const { result } = await run(call(greet, { name: "  " }));
  assert.ok(result._tag === "Failure" && result.failure instanceof BlankName);
});

await test("welcome greets through greet: two events, one trace, the name on both", async () => {
  const { events, result } = await run(call(welcome, { name: "Ada" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { message: "Hello, Ada, welcome aboard" });
  const [inner, outer] = events;
  assert.equal(inner?.action, "greeter::greet");
  assert.equal(outer?.action, "greeter::welcome");
  assert.equal(inner?.traceId, outer?.traceId);
  assert.deepEqual(outer?.welcome, { greeted: true, name: "Ada" });
});

await test("welcome passes BlankName on, typed, with no stack in either event", async () => {
  const { events, result } = await run(call(welcome, { name: "" }));
  assert.ok(result._tag === "Failure" && result.failure instanceof BlankName);
  assert.equal(events.length, 2);
  for (const event of events) {
    assert.equal(event.failure, "BlankName");
    assert.equal(JSON.stringify(event).includes("stack"), false);
  }
});

await test("shout puts the message in capitals", async () => {
  const { result } = await run(call(shout, { message: "Hello, Ada" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { message: "HELLO, ADA" });
});

await test("the worker hands out greet's view, which calls greeter::shout", async () => {
  const { result } = await run(
    call(viewReader(manifest.name), {
      uri: `ui://${manifest.name}/greet.html`,
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.mimeType, "text/html;profile=mcp-app");
  assert.ok(result.success.text.includes("iiiView()"));
  assert.ok(result.success.text.includes(`view.call("${shout.id}"`));
});

await test("a greeting changed in iii is used without a restart", async () => {
  // iii's configuration worker, standing in: the entry holds what a person last set.
  let stored = { greeting: "Hello" };
  // Every part of the worker that listens for a reconnect hears it: a PubSub, not a Queue.
  const reconnected = await Effect.runPromise(PubSub.unbounded<undefined>());
  const worker = serve(greetLive).pipe(
    Layer.provide(settings.layer),
    Layer.provideMerge(
      testLayer({
        intercept: ({ functionId }, proceed) => {
          if (functionId === "configuration::ensure") {
            return Effect.succeed({ action: "kept" });
          }
          if (functionId === "configuration::get") {
            return Effect.succeed({ id: manifest.name, value: stored });
          }
          return proceed;
        },
        name: manifest.name,
        // The settings are read again whenever the connection comes back.
        reconnects: Stream.fromPubSub(reconnected),
      })
    )
  );
  const message = call(greet, { name: "Ada" }).pipe(
    Effect.map((answer) => answer.message)
  );
  const seen = await Effect.runPromise(
    Effect.gen(function* changed() {
      const before = yield* message;
      const context = yield* Effect.context<IIIWorker>();
      stored = { greeting: "Hi" };
      // The reload happens in the background: wait for what the test asserts, not for a time.
      // Each check says the connection is back again, in case the first was published before
      // the worker listened.
      yield* waitFor(
        "the new greeting",
        PubSub.publish(reconnected, undefined).pipe(
          Effect.andThen(message),
          Effect.map((now) => now === "Hi, Ada"),
          Effect.orElseSucceed(() => false),
          Effect.provide(context)
        )
      );
      return before;
    }).pipe(Effect.provide(worker))
  );
  assert.equal(seen, "Hello, Ada");
});
