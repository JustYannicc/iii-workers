import assert from "node:assert/strict";

import { Effect } from "effect";
import { AtomRegistry } from "effect/reactivity";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { test } from "vitest";

import {
  accounts,
  challenge,
  connectAws,
  refreshNow,
  signInNeeded,
} from "../ui/src/state.ts";

const input = {
  account: "work",
  start_url: "https://example.eu-west-1.portal.amazonaws.com",
};
const started = {
  account: "work",
  attempt: "example-attempt",
  code: "WXYZ-1234",
  expires_at: "2099-01-01T00:00:00Z",
  link: "https://example.awsapps.com/start/#/device?user_code=WXYZ-1234",
};

const listing = {
  accounts: [],
  default: null,
  refreshed_at: null,
  sign_in: "work",
};

test("the page shows the code while waiting, then reads and refreshes the sign-in just connected", async () => {
  let polls = 0;
  const console = fakeConsole((id) => {
    if (id === "aws::sign-in::start") {
      return started;
    }
    if (id === "aws::sign-in::state") {
      polls += 1;
      return polls === 1
        ? { state: "waiting" }
        : { account: "work", state: "connected" };
    }
    return listing;
  });
  const registry = console.registry();
  registry.mount(accounts);
  registry.mount(connectAws);
  registry.mount(refreshNow);
  const codes: string[] = [];
  registry.subscribe(challenge, (value) => {
    if (value !== undefined) {
      codes.push(value.code);
    }
  });
  await Effect.runPromise(AtomRegistry.getResult(registry, accounts));
  registry.set(connectAws, input);
  const done = await Effect.runPromise(
    AtomRegistry.getResult(registry, connectAws, { suspendOnWaiting: true })
  );
  assert.equal(done.state, "connected");
  assert.deepEqual(codes, [started.code]);
  assert.equal(registry.get(challenge), undefined);
  await Effect.runPromise(
    AtomRegistry.getResult(registry, accounts, { suspendOnWaiting: true })
  );
  registry.set(refreshNow, {});
  await Effect.runPromise(AtomRegistry.getResult(registry, refreshNow));
  assert.deepEqual(console.calls, [
    { functionId: "aws::accounts::list", payload: {} },
    { functionId: "aws::sign-in::start", payload: input },
    {
      functionId: "aws::sign-in::state",
      payload: { attempt: started.attempt },
    },
    {
      functionId: "aws::sign-in::state",
      payload: { attempt: started.attempt },
    },
    { functionId: "aws::accounts::list", payload: { account: "work" } },
    { functionId: "aws::accounts::refresh", payload: { account: "work" } },
  ]);
});

test("a failed or expired sign-in drops the code, keeps the reason and allows another start", async () => {
  const outcomes = [
    { state: "failed", reason: "Declined." },
    { state: "over", reason: "Start again." },
  ];
  const remaining = [...outcomes];
  const console = fakeConsole((id) =>
    id === "aws::sign-in::start" ? started : remaining.shift()
  );
  const registry = console.registry();
  registry.mount(challenge);
  registry.mount(connectAws);
  const tryOnce = async () => {
    registry.set(connectAws, input);
    const result = await Effect.runPromise(
      AtomRegistry.getResult(registry, connectAws, { suspendOnWaiting: true })
    );
    assert.equal(registry.get(challenge), undefined);
    return result;
  };
  assert.deepEqual([await tryOnce(), await tryOnce()], outcomes);
  assert.deepEqual(
    console.calls.map((made) => made.functionId),
    [
      "aws::sign-in::start",
      "aws::sign-in::state",
      "aws::sign-in::start",
      "aws::sign-in::state",
    ]
  );
});

test("a refresh needing the person prompts for the same sign-in even with a cached listing", async () => {
  const console = fakeConsole((id) => {
    if (id === "aws::accounts::refresh") {
      throw typedFailure(id, {
        _tag: "SignInRequired",
        account: "work",
        reason: "Expired.",
        service: "aws",
        sign_in_url: "https://example.com/connect/start?service=aws",
      });
    }
    return id === "aws::sign-in::start"
      ? started
      : { state: "connected", account: "work" };
  });
  const registry = console.registry();
  registry.mount(signInNeeded);
  registry.mount(refreshNow);
  registry.mount(connectAws);
  registry.set(refreshNow, {});
  await Effect.runPromise(
    Effect.flip(AtomRegistry.getResult(registry, refreshNow))
  );
  assert.equal(registry.get(signInNeeded)?.account, "work");
  registry.set(connectAws, input);
  await Effect.runPromise(AtomRegistry.getResult(registry, connectAws));
  assert.equal(registry.get(signInNeeded), undefined);
});
