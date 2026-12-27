// A sign-in's start asks its service two things before the person sees a page: its addresses, and an app
// of its own. A connection that broke once goes unseen; a no is not said as an outage; and the log says
// which step went wrong and how, with no address and none of the service's words.
import assert from "node:assert/strict";

import { Effect, Exit, Logger } from "effect";
import { onTestFinished, test } from "vitest";

import { services } from "../src/accounts.ts";
import { signInTabLive } from "../src/sign-in-tab.ts";
import { makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";
import type { Provider } from "./provider.ts";

/** A press on Sign in at a provider whose first requests go wrong this way. */
const press = async (wrong: Partial<Provider["startsWrong"]>) => {
  const provider = await startProvider();
  provider.startsWrong.addresses.push(...(wrong.addresses ?? []));
  provider.startsWrong.registration.push(...(wrong.registration ?? []));
  const { run, close } = open(makeWorld());
  onTestFinished(close);
  const lines: string[] = [];
  const logger = Logger.make(({ message }) => {
    lines.push(JSON.stringify(message));
  });
  const input = { account: "work", service: provider.service.id };
  const exit = await run(
    Effect.gen(function* pressed() {
      yield* services.set(provider.service.id, provider.service);
      const review = yield* signInTabLive.handler(input);
      assert.ok("confirm" in review);
      return yield* signInTabLive.handler({
        ...input,
        confirm: review.confirm,
      });
    }).pipe(Effect.provide(Logger.layer([logger])))
  );
  const log = lines.filter((line) => line.includes("sign-in's start"));
  const { host } = new URL(provider.service.api.base_url);
  assert.ok(!log.join("\n").includes(host), "no address in the log");
  return {
    exit,
    log,
    registrations: provider.registrations,
    said: Exit.isFailure(exit) ? JSON.stringify(exit.cause) : "",
  };
};

test("a connection that broke at either step is asked once more, and the person sees nothing of it", async () => {
  const pressed = await press({
    addresses: ["dropped"],
    registration: ["dropped"],
  });
  assert.ok(Exit.isSuccess(pressed.exit), pressed.said);
  assert.ok("url" in pressed.exit.value);
  assert.equal(pressed.registrations, 1);
  assert.equal(pressed.log.length, 2);
  assert.match(pressed.log[0] ?? "", /second try.*"step":"addresses"/u);
  assert.match(pressed.log[1] ?? "", /second try.*"step":"registration"/u);
  assert.match(
    pressed.log.join(","),
    /"network":"(?:ECONNRESET|UND_ERR_SOCKET)"/u
  );
});

test("one that broke twice could not be reached, and the log says where and how", async () => {
  const pressed = await press({ registration: ["dropped", "dropped"] });
  assert.match(pressed.said, /sign-in\.not-reached/u);
  assert.equal(pressed.log.length, 1);
  assert.match(
    pressed.log[0] ?? "",
    /start failed.*"network":"(?:ECONNRESET|UND_ERR_SOCKET)".*"step":"registration"/u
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
