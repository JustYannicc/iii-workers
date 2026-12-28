// A sign-in's start asks its service two things before the person sees a page: its addresses, and an app
// of its own. A connection that broke once goes unseen; a no is not said as an outage; and the log says
// which step went wrong and how, with no address and none of the service's words.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

import { Effect, Exit, Fiber, Logger, Schema } from "effect";
import { TestClock } from "effect/testing";
import { onTestFinished, test } from "vitest";

import { services } from "../src/accounts.ts";
import { oauthUnavailable } from "../src/failures.ts";
import { say } from "../src/said.ts";
import { signInTabLive } from "../src/sign-in-tab.ts";
import { noAnswer, startRequest } from "../src/start-requests.ts";
import { makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";
import type { Provider } from "./provider.ts";

const Port = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Int }));

/** A port of this machine nothing listens at. */
const freePort = async () => {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = Port(server.address());
  server.close();
  await once(server, "close");
  return port;
};

/** A press on Sign in at a provider whose first requests go wrong this way. */
const press = async (
  wrong: Partial<Provider["startsWrong"]>,
  where?: {
    readonly registration_endpoint: string;
    /** Runs once the review is there, right before the press is confirmed. */
    readonly reviewed: () => void;
  }
) => {
  const provider = await startProvider();
  const { origin } = new URL(provider.service.api.base_url);
  const service =
    where === undefined
      ? provider.service
      : {
          ...provider.service,
          auth: {
            ...provider.service.auth,
            registration_endpoint: where.registration_endpoint,
            authorization_endpoint: `${origin}/authorize`,
            token_endpoint: `${origin}/token`,
          },
        };
  provider.startsWrong.addresses.push(...(wrong.addresses ?? []));
  provider.startsWrong.registration.push(...(wrong.registration ?? []));
  const { run, close } = open(makeWorld());
  onTestFinished(close);
  const lines: string[] = [];
  const logger = Logger.make(({ message }) => {
    lines.push(JSON.stringify(message));
  });
  const input = { account: "work", service: service.id };
  const exit = await run(
    Effect.gen(function* pressed() {
      yield* services.set(service.id, service);
      const review = yield* signInTabLive.handler(input);
      assert.ok("confirm" in review);
      where?.reviewed();
      return yield* signInTabLive.handler({
        ...input,
        confirm: review.confirm,
      });
    }).pipe(Effect.provide(Logger.layer([logger])))
  );
  const log = lines.filter((line) => line.includes("sign-in server"));
  const { host } = new URL(provider.service.api.base_url);
  assert.ok(!log.join("\n").includes(host), "no address in the log");
  return {
    exit,
    log,
    registrations: provider.registrations,
    said: Exit.isFailure(exit) ? JSON.stringify(exit.cause) : "",
  };
};

const BROKEN = /"network":"(?:ECONNRESET|UND_ERR_SOCKET)"/u;

test("a connection that broke while its addresses were asked for is made once more, and the person sees nothing of it", async () => {
  const pressed = await press({ addresses: ["dropped"] });
  assert.ok(Exit.isSuccess(pressed.exit), pressed.said);
  assert.ok("url" in pressed.exit.value);
  assert.equal(pressed.registrations, 1);
  assert.equal(pressed.log.length, 1);
  assert.match(pressed.log[0] ?? "", /second try.*"step":"addresses"/u);
  assert.match(pressed.log[0] ?? "", BROKEN);

  const twice = await press({ addresses: ["dropped", "dropped"] });
  assert.match(twice.said, /sign-in\.not-reached/u);
});

test("a registration that may have arrived is not sent again, or the service would keep a second app", async () => {
  // Dropped once: a second one would be answered.
  const pressed = await press({ registration: ["dropped"] });
  assert.match(pressed.said, /sign-in\.not-reached/u);
  assert.equal(pressed.registrations, 0);
  assert.equal(pressed.log.length, 1);
  assert.match(
    pressed.log[0] ?? "",
    /no usable answer.*"step":"registration"/u
  );
  assert.match(pressed.log[0] ?? "", BROKEN);
});

test("a registration for which no connection came about goes once more", async () => {
  // Nothing listens there yet, and does a moment later.
  const apps = createServer((_request, response) => {
    response.writeHead(201, { "content-type": "application/json" });
    response.end(JSON.stringify({ client_id: "at-the-second-try" }));
  });
  onTestFinished(() => {
    apps.close();
  });
  const port = await freePort();
  const pressed = await press(
    {},
    {
      registration_endpoint: `http://127.0.0.1:${port}/register`,
      reviewed: () => {
        setTimeout(() => {
          apps.listen(port, "127.0.0.1");
        }, 100);
      },
    }
  );
  assert.ok(Exit.isSuccess(pressed.exit), pressed.said);
  assert.ok("url" in pressed.exit.value);
  assert.match(pressed.exit.value.url, /client_id=at-the-second-try/u);
  assert.match(
    pressed.log[0] ?? "",
    /second try.*"network":"ECONNREFUSED".*"step":"registration"/u
  );
});

test.each([
  ["addresses", 404, "refused-at-start"],
  ["registration", 400, "refused-at-start"],
  ["registration", 403, "refused-at-start"],
  ["registration", 429, "not-reached"],
  ["registration", 503, "not-reached"],
] as const)(
  "a service that answers for its %s with %i is said as %s, and is not asked again",
  async (step, status, said) => {
    const pressed = await press({ [step]: [status] });
    assert.ok(pressed.said.includes(`sign-in.${said}`), pressed.said);
    assert.equal(pressed.registrations, 0);
    assert.equal(pressed.log.length, 1);
    assert.match(pressed.log[0] ?? "", new RegExp(`"status":${status}`, "u"));
    assert.ok(!pressed.log.join(",").includes("invalid_client_metadata"));
  }
);

/** The system's error for a call that failed, as the HTTP client wraps it. */
const failedAt = (code: string, syscall: string) =>
  new TypeError("fetch failed", {
    cause: Object.assign(new Error(code), { code, syscall }),
  });

const REFUSED = failedAt("ECONNREFUSED", "connect");
const NO_NAME = failedAt("EAI_AGAIN", "getaddrinfo");
const BROKE = failedAt("UND_ERR_SOCKET", "read");
const LATE = new DOMException("late", "TimeoutError");

test.each([
  ["registration", "a connection that was refused", REFUSED, 0, 2],
  ["registration", "a name nobody could look up", NO_NAME, 0, 2],
  ["registration", "a name nobody looked up for long", NO_NAME, 10, 1],
  ["registration", "a connection that broke", BROKE, 0, 1],
  ["addresses", "a connection that broke", BROKE, 0, 2],
  ["addresses", "a connection that broke after long", BROKE, 12, 1],
  ["addresses", "a name nobody looked up for long", NO_NAME, 10, 1],
  ["addresses", "no answer in time", LATE, 10, 1],
] as const)(
  "%s: %s is asked again only when it failed soon and may be",
  async (step, _what, error, seconds, times) => {
    let sent = 0;
    const request = Effect.gen(function* asked() {
      sent += 1;
      yield* Effect.sleep(`${seconds} seconds`);
      return yield* Effect.fail({
        code: undefined,
        failure: oauthUnavailable(say("check.offline")),
        status: undefined,
        unanswered: noAnswer(error),
      });
    });
    const exit = await Effect.runPromiseExit(
      Effect.gen(function* started() {
        const start = yield* Effect.forkChild(startRequest(step, request));
        yield* TestClock.adjust("60 seconds");
        return yield* Fiber.join(start);
      }).pipe(Effect.provide([Logger.layer([]), TestClock.layer()]))
    );
    assert.ok(Exit.isFailure(exit));
    assert.equal(sent, times);
  }
);
