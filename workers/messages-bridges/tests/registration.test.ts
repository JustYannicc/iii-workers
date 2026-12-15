// Registering with connect, on TestClock: one service per described network, asked again every
// 5 seconds while connect is not there and every 10 minutes while it refuses the description,
// which today's connect does (its schema has no worker_steps sign-in). What it answers is said
// once per change, never on every try, and the worker serves its functions meanwhile.
import assert from "node:assert/strict";

import { registerService } from "connect/contracts";
import { Effect, Fiber, Layer, Logger } from "effect";
import { TestClock } from "effect/testing";
import { call, implement, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { forget } from "../src/contracts.ts";
import { Machine } from "../src/machine.ts";
import { registering, servicesOf } from "../src/registration.ts";
import { forgetLive } from "../src/sign-in.ts";

const machine = {
  bridges: [
    { network: "whatsapp", secret: "secret://WA", url: "http://127.0.0.1:1" },
    {
      network: "smoke-signals",
      secret: "secret://SMOKE",
      url: "http://127.0.0.1:2",
    },
  ],
  homeserver: "http://127.0.0.1:3",
  token: "secret://MATRIX",
  user: "@iii:chats.example.org",
};

/** connect as it is today: its own contract, whose schema refuses a worker_steps description. */
const todaysConnect = implement(registerService, () =>
  Effect.succeed({
    service: "never",
    sign_in_url: "https://example.org/sign-in",
  })
);

const run = async (withConnect: boolean, minutes: number) => {
  const lines: string[] = [];
  const attempts: string[] = [];
  const capture = Logger.layer([
    Logger.make(({ logLevel, message }) => {
      lines.push(`${logLevel}: ${String(message)}`);
    }),
  ]);
  const served = withConnect
    ? serve(todaysConnect, forgetLive)
    : serve(forgetLive);
  const layer = served.pipe(
    Layer.provideMerge(Layer.succeed(Machine, machine)),
    Layer.provideMerge(
      testLayer({
        caller: { worker: "connect" },
        intercept: (sent, proceed) => {
          if (sent.functionId === registerService.id) {
            attempts.push(JSON.stringify(sent.payload));
          }
          return proceed;
        },
      })
    ),
    Layer.provideMerge(TestClock.layer()),
    Layer.provideMerge(capture)
  );
  const forgotten = await Effect.runPromise(
    Effect.gen(function* registeringWhileServing() {
      const fiber = yield* Effect.forkChild(
        registering({ notAnswering: "5 seconds", refused: "10 minutes" })
      );
      for (let minute = 0; minute < minutes; minute += 1) {
        yield* TestClock.adjust("1 minute");
      }
      // The worker answers its own functions while the registration waits.
      const answer = yield* call(forget, {
        account: "personal",
        service: "messages-bridges-whatsapp",
      });
      yield* Fiber.interrupt(fiber);
      return answer;
    }).pipe(Effect.provide(layer))
  );
  return { attempts, forgotten, lines };
};

test("one service per network a module describes, named for the worker", () => {
  assert.deepEqual(servicesOf(machine.bridges), [
    { id: "messages-bridges-whatsapp", name: "WhatsApp" },
  ]);
});

test("today's connect refuses the description: said once, asked again every 10 minutes, serving meanwhile", async () => {
  const { attempts, forgotten, lines } = await run(true, 20);
  assert.equal(attempts.length, 3);
  assert.deepEqual(JSON.parse(attempts[0] ?? "{}"), {
    auth: { kept: "on_machine", type: "worker_steps" },
    id: "messages-bridges-whatsapp",
    name: "WhatsApp",
  });
  const said = lines.filter((line) => line.includes("registration"));
  assert.deepEqual(said, [
    "Warn: messages-bridges registration with connect of messages-bridges-whatsapp failed: connect does not take this registration yet (invalid_input): it has no worker_steps sign-in",
  ]);
  assert.deepEqual(forgotten, { forgotten: false });
});

test("connect not there yet: asked again every 5 seconds, said once", async () => {
  const { attempts, lines } = await run(false, 1);
  assert.equal(attempts.length, 13);
  assert.deepEqual(
    lines.filter((line) => line.includes("registration")),
    [
      "Warn: messages-bridges registration with connect of messages-bridges-whatsapp failed: connect is not answering yet (function_not_found)",
    ]
  );
});
