// What connect and its kit log when something fails: a failure's kind, tag, code or one of
// connect's phrases, never a failure's message or an answer's text, which may carry a key or an
// address someone else chose.
import assert from "node:assert/strict";

import { Deferred, Effect, Layer, Logger, Option, Schema } from "effect";
import { TestClock } from "effect/testing";
import { implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import { functionsList, webFetch } from "../src/callees.ts";
import { registerService, ServiceRejected } from "../src/contracts.ts";
import type { Service } from "../src/contracts.ts";
import { defineService } from "../src/kit.ts";
import { probeOn } from "../src/self-fetch.ts";
import type { Machine } from "../src/self-fetch.ts";
import { makeWorld, open } from "./harness.ts";

/** What a failure must never carry into a log: a key, and an address of someone else's. */
const LEAK =
  "sk_live_0123456789abcdefghij at https://evil.example.com/hook?token=t0p";

const leaks = (lines: readonly string[]) =>
  lines.filter(
    (line) =>
      line.includes("sk_live") ||
      line.includes("evil.example") ||
      line.includes("token=")
  );

const service: Service = {
  api: { base_url: "https://api.example.com" },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  id: "quiet",
  name: "Quiet",
};

/** The lines logged while the kit registers `service` with a connect that answers as `connect` does. */
const registering = async (
  connect: Layer.Layer<never, never, IIIWorker>,
  until: (line: string) => boolean
) => {
  const lines: string[] = [];
  const seen = Deferred.makeUnsafe<undefined>();
  const capture = Logger.layer([
    Logger.make(({ message }) => {
      const line = String(message);
      lines.push(line);
      if (until(line)) {
        Deferred.doneUnsafe(seen, Effect.undefined);
      }
    }),
  ]);
  const worker = defineService(service).registered.pipe(
    Layer.provideMerge(connect),
    Layer.provideMerge(testLayer({ name: "quiet" }))
  );
  await Effect.runPromise(
    Deferred.await(seen).pipe(
      Effect.provide(worker),
      Effect.scoped,
      Effect.provide(capture)
    )
  );
  return lines;
};

test("a description connect refuses is logged by connect's phrase, never the reason that came back", async () => {
  // As it would come over the bus from connect, its reason forged.
  const refused = Schema.decodeUnknownSync(ServiceRejected)({
    _tag: "ServiceRejected",
    reason: LEAK,
    said: { args: {}, id: "services.bad-name" },
  });
  const lines = await registering(
    serve(implement(registerService, () => Effect.fail(refused))),
    (line) => line.startsWith("connect did not register")
  );
  assert.ok(
    lines.some(
      (line) =>
        line ===
        "connect did not register quiet (ServiceRejected: services.bad-name)"
    ),
    lines.join("\n")
  );
  assert.deepEqual(leaks(lines), []);
});

test("a call to connect that fails is logged by its tag and code, never its message", async () => {
  const lines = await registering(
    serve(implement(registerService, () => Effect.die(new Error(LEAK)))),
    (line) => line.startsWith("Registering quiet with connect failed")
  );
  assert.ok(
    lines.some((line) =>
      line.startsWith("Registering quiet with connect failed: CallFailed")
    ),
    lines.join("\n")
  );
  assert.deepEqual(leaks(lines), []);
});

/** The http worker answers connect's marker on loopback, and nowhere else. */
const loopbackOnly: Machine = {
  addresses: Effect.succeed([]),
  answers: (base) =>
    Effect.succeed(base === "http://127.0.0.1:3111" ? "connect" : "other"),
};

test("what web::fetch failed with, or answered, is said by its kind, never its text or the address", async () => {
  const lines: string[] = [];
  const world = makeWorld({
    deliver_to: { chat: ["slack"] },
    onLog: (_level, message) => {
      lines.push(message);
    },
  });
  const { close, run } = open(world);
  const listed = serve(
    implement(functionsList, () =>
      Effect.succeed({
        functions: [{ function_id: webFetch.id, worker_name: "web" }],
      })
    )
  );
  const probed = (web: Layer.Layer<never, never, IIIWorker>) =>
    probeOn(loopbackOnly).pipe(Effect.provide(Layer.mergeAll(listed, web)));
  const exit = await run(
    Effect.gen(function* probing() {
      const failed = yield* probed(
        serve(implement(webFetch, () => Effect.die(new Error(LEAK))))
      );
      const answered = yield* probed(
        serve(
          implement(webFetch, () =>
            Effect.succeed({ error: LEAK, ok: false as const })
          )
        )
      );
      return { answered, failed };
    })
  );
  await close();
  assert.ok(exit._tag === "Success", String(exit));
  // Neither settles whether web reaches this engine.
  for (const found of [exit.value.failed, exit.value.answered]) {
    assert.equal(Option.getOrUndefined(found)?.code, "self_fetch_unknown");
  }
  const said = lines.filter((line) => line.startsWith("Asking web::fetch"));
  assert.deepEqual(said, [
    "Asking web::fetch about this engine's own address failed: call_failed",
    "Asking web::fetch about this engine's own address failed: answered_error",
  ]);
  assert.deepEqual(leaks(lines), []);
  assert.equal(
    said.some((line) => line.includes("127.0.0.1")),
    false
  );
});

test("a connect that cannot answer is asked again until it does, and that is said once, not on every try", async () => {
  const lines: string[] = [];
  let tries = 0;
  // Down for its first four tries, as a connect whose store does not read is.
  const connect = serve(
    implement(registerService, () =>
      Effect.suspend(() => {
        tries += 1;
        return tries <= 4
          ? Effect.die(new Error("connect could not read its state"))
          : Effect.succeed({
              service: service.id,
              sign_in_url: `https://engine.example.com/connect/start?service=${service.id}`,
            });
      })
    )
  );
  const answered = () => tries >= 5;
  const capture = Logger.layer([
    Logger.make(({ message }) => {
      lines.push(String(message));
    }),
  ]);
  const worker = defineService(service).registered.pipe(
    Layer.provideMerge(connect),
    Layer.provideMerge(testLayer({ name: "quiet" })),
    Layer.provideMerge(TestClock.layer())
  );
  await Effect.runPromise(
    Effect.gen(function* waitForIt() {
      // Five seconds at a time, as the kit waits between tries, until connect has answered.
      for (let step = 0; step < 20; step += 1) {
        if (answered()) {
          break;
        }
        yield* TestClock.adjust("5 seconds");
        yield* Effect.yieldNow;
      }
    }).pipe(Effect.provide(worker), Effect.scoped, Effect.provide(capture))
  );
  assert.equal(tries, 5);
  assert.deepEqual(
    lines.filter((line) => line.startsWith("Registering quiet with connect")),
    [
      "Registering quiet with connect failed: CallFailed, invocation_failed",
      "Registering quiet with connect works again",
    ]
  );
});
