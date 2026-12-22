import assert from "node:assert/strict";

import { Effect, Predicate } from "effect";
import { AtomRegistry } from "effect/reactivity";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { test } from "vitest";

import {
  accounts,
  chooseSignIn,
  connectAws,
  refreshNow,
  shownAccounts,
  signInNeeded,
  signInPrompt,
} from "../ui/src/state.ts";

const listing = {
  accounts: [
    {
      account_id: "123456789012",
      account_name: "Sandbox",
      production: false,
      roles: ["Reader"],
    },
  ],
  default: { account_id: "123456789012", role: "Reader" },
  refreshed_at: null,
  sign_in: "first",
};
const connection = {
  service: "aws",
  sign_in_url: "https://example.com/connect/start?service=aws",
};
const current = (registry: AtomRegistry.AtomRegistry) =>
  AtomRegistry.getResult(registry, accounts, { suspendOnWaiting: true });

test("a failed second listing cannot expose the first sign-in's controls", async () => {
  const console = fakeConsole((id, payload) => {
    if (id === "aws::sign-in::start") {
      return {
        account: "second",
        attempt: "attempt",
        code: "WXYZ-1234",
        expires_at: "2099-01-01T00:00:00Z",
        link: "https://example.awsapps.com/start/#/device",
      };
    }
    if (id === "aws::sign-in::state") {
      return { state: "connected", account: "second" };
    }
    if (Predicate.hasProperty(payload, "account")) {
      throw typedFailure(id, {
        _tag: "ServiceUnavailable",
        reason: "Unavailable.",
        service: "aws",
      });
    }
    return listing;
  });
  const registry = console.registry();
  registry.mount(shownAccounts);
  registry.mount(connectAws);
  await Effect.runPromise(current(registry));
  assert.equal(registry.get(shownAccounts)?.sign_in, "first");
  registry.set(connectAws, {
    account: "second",
    start_url: "https://example.awsapps.com/start",
  });
  await Effect.runPromise(AtomRegistry.getResult(registry, connectAws));
  const failed = await Effect.runPromise(Effect.flip(current(registry)));
  assert.equal(failed._tag, "ServiceUnavailable");
  assert.deepEqual(console.calls.at(-1)?.payload, { account: "second" });
  assert.equal(registry.get(shownAccounts), undefined);
});

test("a successful reread clears a failed refresh after renewal in another tab", async () => {
  const console = fakeConsole((id) => {
    if (id === "aws::accounts::refresh") {
      throw typedFailure(id, {
        ...connection,
        _tag: "SignInRequired",
        account: "first",
        reason: "Expired.",
      });
    }
    return listing;
  });
  const registry = console.registry();
  registry.mount(signInPrompt);
  registry.mount(refreshNow);
  await Effect.runPromise(current(registry));
  registry.set(refreshNow, { account: "first" });
  await Effect.runPromise(
    Effect.flip(AtomRegistry.getResult(registry, refreshNow))
  );
  assert.deepEqual(registry.get(signInPrompt), {
    kind: "renew",
    account: "first",
  });
  registry.refresh(accounts);
  await Effect.runPromise(current(registry));
  assert.equal(registry.get(signInNeeded), undefined);
  assert.equal(registry.get(signInPrompt), undefined);
  assert.equal(registry.get(shownAccounts)?.sign_in, "first");
});

test("with no default the page offers the connected names and reads the chosen one", async () => {
  const names = ["first", "second"];
  const console = fakeConsole((id, payload) => {
    if (!Predicate.hasProperty(payload, "account")) {
      throw typedFailure(id, {
        ...connection,
        _tag: "AccountNotFound",
        available: names,
      });
    }
    return { ...listing, sign_in: "second" };
  });
  const registry = console.registry();
  registry.mount(signInPrompt);
  registry.mount(chooseSignIn);
  await Effect.runPromise(Effect.flip(current(registry)));
  assert.deepEqual(registry.get(signInPrompt), { kind: "choose", names });
  registry.set(chooseSignIn, "second");
  await Effect.runPromise(current(registry));
  assert.equal(registry.get(signInPrompt), undefined);
  assert.equal(registry.get(shownAccounts)?.sign_in, "second");
  assert.deepEqual(console.calls, [
    { functionId: "aws::accounts::list", payload: {} },
    { functionId: "aws::accounts::list", payload: { account: "second" } },
  ]);
});

test("a connected portal with no role assignments needs no new device sign-in", async () => {
  const console = fakeConsole(() => ({
    ...listing,
    accounts: [],
    default: null,
  }));
  const registry = console.registry();
  registry.mount(signInPrompt);
  await Effect.runPromise(current(registry));
  assert.equal(registry.get(signInPrompt), undefined);
  assert.equal(registry.get(shownAccounts)?.sign_in, "first");
});
