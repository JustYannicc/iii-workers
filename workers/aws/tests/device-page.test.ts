import assert from "node:assert/strict";

import { Effect } from "effect";
import { AtomRegistry } from "effect/reactivity";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { test } from "vitest";

import {
  accounts,
  challenge,
  connectAws,
  region,
  signInName,
  signInPrompt,
  startUrl,
} from "../ui/src/state.ts";

const input = {
  account: "main",
  start_url: "https://example.awsapps.com/start",
  region: "eu-west-1",
};
const code = {
  account: input.account,
  attempt: "sample",
  code: "WXYZ-1234",
  expires_at: "2099-01-01T00:00:00Z",
  link: "https://example.awsapps.com/?user_code=WXYZ-1234",
};
const listing = {
  accounts: [],
  default: null,
  refreshed_at: null,
  sign_in: "main",
};
const connection = {
  service: "aws",
  sign_in_url: "https://example.com/connect",
};
const missing = (id: string) =>
  typedFailure(id, { ...connection, _tag: "AccountNotFound", available: [] });

const read = (registry: AtomRegistry.AtomRegistry) =>
  AtomRegistry.getResult(registry, accounts, { suspendOnWaiting: true });

test("a scheduled read after removal clears the renewal fields before offering a new sign-in", async () => {
  let removed = false;
  const console = fakeConsole((id) => {
    if (removed) {
      throw missing(id);
    }
    throw typedFailure(id, {
      ...connection,
      _tag: "SignInRequired",
      account: input.account,
      reason: "Expired.",
    });
  });
  const registry = console.registry();
  registry.mount(startUrl);
  registry.mount(region);
  registry.mount(signInName);
  await Effect.runPromise(Effect.flip(read(registry)));
  assert.deepEqual(registry.get(signInPrompt), {
    kind: "renew",
    account: "main",
  });
  registry.set(startUrl, input.start_url);
  registry.set(region, input.region);
  await console.fire("aws::accounts::check");
  await Effect.runPromise(Effect.flip(read(registry)));
  assert.equal(registry.get(startUrl), input.start_url);
  removed = true;
  await console.fire("aws::accounts::check");
  await Effect.runPromise(Effect.flip(read(registry)));
  assert.deepEqual(registry.get(signInPrompt), { kind: "new" });
  assert.equal(registry.get(startUrl), "");
  assert.equal(registry.get(region), "");
  assert.equal(registry.get(signInName), undefined);
  assert.ok(
    console.calls.every((call) => call.functionId === "aws::accounts::list")
  );
});

test("a background listing cannot hide an active verification code", async () => {
  const asked = Promise.withResolvers<boolean>();
  const finish = Promise.withResolvers<{
    state: "connected";
    account: string;
  }>();
  let available = false;
  const console = fakeConsole(async (id) => {
    if (id === "aws::sign-in::start") {
      return code;
    }
    if (id === "aws::sign-in::state") {
      asked.resolve(true);
      return await finish.promise;
    }
    if (!available) {
      throw missing(id);
    }
    return listing;
  });
  const registry = console.registry();
  registry.mount(accounts);
  registry.mount(signInPrompt);
  registry.mount(challenge);
  registry.mount(connectAws);
  await Effect.runPromise(Effect.flip(read(registry)));
  registry.set(connectAws, input);
  await asked.promise;
  available = true;
  await console.fire("aws::accounts::check");
  await Effect.runPromise(read(registry));
  const prompt = registry.get(signInPrompt);
  const shown = registry.get(challenge);
  finish.resolve({ state: "connected", account: input.account });
  await Effect.runPromise(AtomRegistry.getResult(registry, connectAws));
  await Effect.runPromise(read(registry));
  assert.deepEqual(prompt, { kind: "new" });
  assert.equal(shown?.code, code.code);
  assert.equal(registry.get(challenge), undefined);
  assert.equal(registry.get(signInPrompt), undefined);
});

test("a browser ahead of Connect keeps the code and polls until Connect decides", async () => {
  const answers = [
    { state: "waiting" },
    { state: "connected", account: "main" },
  ];
  const console = fakeConsole((id) =>
    id === "aws::sign-in::start"
      ? { ...code, expires_at: "2000-01-01T00:00:00Z" }
      : answers.shift()
  );
  const registry = console.registry();
  registry.mount(challenge);
  registry.mount(connectAws);
  const shown: string[] = [];
  registry.subscribe(challenge, (value) => {
    if (value !== undefined) {
      shown.push(value.code);
    }
  });
  registry.set(connectAws, input);
  const result = await Effect.runPromise(
    AtomRegistry.getResult(registry, connectAws)
  );
  assert.equal(result.state, "connected");
  assert.deepEqual(shown, [code.code]);
  assert.deepEqual(
    console.calls.map((call) => call.functionId),
    ["aws::sign-in::start", "aws::sign-in::state", "aws::sign-in::state"]
  );
});
