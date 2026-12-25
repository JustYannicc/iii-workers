// Registering with connect, on TestClock: one service per described network, taken by connect's
// own contract at once, asked again every 5 seconds while connect is not there and every 10
// minutes while a connect from before worker_steps refuses the description. What it answers is
// said once per change, never on every try, and the worker serves its functions meanwhile.
import assert from "node:assert/strict";

import { registerService, StepsDescription } from "connect/contracts";
import { Effect, Fiber, Layer, Logger, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call, defineFunction, implement, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { forget } from "../src/contracts.ts";
import { Machine } from "../src/machine.ts";
import { registering, servicesOf } from "../src/registration.ts";
import { settings } from "../src/settings.ts";
import { forgetLive } from "../src/sign-in.ts";

/** The worker's settings, as the tests' world has them. */
const TEST_SETTINGS = {
  events: false,
  foundSeconds: 1,
  healthMinutes: 5,
  logoutSeconds: 10,
  lookGapSeconds: 1,
  mostAttachmentMegabytes: 1,
  mostWaiting: 100,
  raiseAttempts: 3,
  raisesPerLook: 25,
  reportMinutes: 60,
  retrySeconds: 15,
  stepWaitSeconds: 1,
  ownSignInHours: 24,
  handOverHours: 24,
  sweepMinutes: 30,
  syncSeconds: 1,
};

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

/** connect as it is: its own contract, which takes a worker_steps description. */
const todaysConnect = implement(registerService, (given) =>
  Effect.succeed({
    service: given.id,
    sign_in_url: `https://example.org/connect/start?service=${given.id}`,
  })
);

/** A connect from before worker_steps: its schema asks every description for an API. */
const olderConnect = implement(
  defineFunction({
    ...registerService,
    input: Schema.Struct({
      api: Schema.Struct({ base_url: Schema.String }),
      id: Schema.String,
      name: Schema.String,
    }),
  }),
  (given) =>
    Effect.succeed({
      service: given.id,
      sign_in_url: `https://example.org/connect/start?service=${given.id}`,
    })
);

/** A connect whose first two answers are a call that failed, as while it cannot say who called. */
const failingConnect = () => {
  let failures = 2;
  return implement(registerService, (given) =>
    Effect.suspend(() => {
      failures -= 1;
      return failures >= 0
        ? Effect.die(new Error("Try again."))
        : Effect.succeed({
            service: given.id,
            sign_in_url: `https://example.org/connect/start?service=${given.id}`,
          });
    })
  );
};

const CONNECTS = {
  failing: failingConnect,
  none: () => {},
  older: () => olderConnect,
  today: () => todaysConnect,
};

const run = async (
  which: keyof typeof CONNECTS,
  minutes: number,
  environment = machine
) => {
  const lines: string[] = [];
  const attempts: string[] = [];
  const capture = Logger.layer([
    Logger.make(({ logLevel, message }) => {
      lines.push(`${logLevel}: ${String(message)}`);
    }),
  ]);
  const connect = CONNECTS[which]();
  const served =
    connect === undefined ? serve(forgetLive) : serve(connect, forgetLive);
  const layer = served.pipe(
    Layer.provideMerge(Layer.succeed(Machine, environment)),
    Layer.provideMerge(settings.of(TEST_SETTINGS)),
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

test("connect takes the description at once, and nothing is said", async () => {
  const { attempts, lines } = await run("today", 20);
  assert.equal(attempts.length, 1);
  // Exactly connect's worker_steps description: its id, its name and that auth, no other key.
  assert.deepEqual(
    Schema.decodeUnknownSync(StepsDescription)(
      JSON.parse(attempts[0] ?? "{}"),
      {
        onExcessProperty: "error",
      }
    ),
    {
      auth: { accounts: "several", kept: "on_machine", type: "worker_steps" },
      id: "messages-bridges-whatsapp",
      name: "WhatsApp",
    }
  );
  assert.deepEqual(
    lines.filter((line) => line.includes("registration")),
    []
  );
});

test("a connect from before worker_steps refuses the description: said once, asked again every 10 minutes, serving meanwhile", async () => {
  const { attempts, forgotten, lines } = await run("older", 20);
  assert.equal(attempts.length, 3);
  assert.deepEqual(JSON.parse(attempts[0] ?? "{}"), {
    auth: { accounts: "several", kept: "on_machine", type: "worker_steps" },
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
  const { attempts, lines } = await run("none", 1);
  assert.equal(attempts.length, 13);
  assert.deepEqual(
    lines.filter((line) => line.includes("registration")),
    [
      "Warn: messages-bridges registration with connect of messages-bridges-whatsapp failed: connect is not answering yet (function_not_found)",
    ]
  );
});

test("a call that failed inside connect is no refusal: asked again after 5 seconds until it is taken", async () => {
  const { attempts, lines } = await run("failing", 1);
  assert.equal(attempts.length, 3);
  assert.deepEqual(
    lines.filter(
      (line) => line.startsWith("Warn") && line.includes("registration")
    ),
    [
      "Warn: messages-bridges registration with connect of messages-bridges-whatsapp failed: connect is not answering yet (invocation_failed)",
    ]
  );
});

for (const [network, name] of [
  ["signal", "Signal"],
  ["telegram", "Telegram"],
] as const) {
  test(`${name} registers with Connect for several accounts on this machine`, async () => {
    const { attempts } = await run("today", 1, {
      ...machine,
      bridges: [
        {
          network,
          secret: "secret://SECOND",
          url: "http://127.0.0.1:1",
        },
      ],
    });
    assert.equal(attempts.length, 1);
    assert.deepEqual(
      Schema.decodeUnknownSync(StepsDescription)(
        JSON.parse(attempts[0] ?? "{}")
      ),
      {
        auth: { accounts: "several", kept: "on_machine", type: "worker_steps" },
        id: `messages-bridges-${network}`,
        name,
      }
    );
  });
}
