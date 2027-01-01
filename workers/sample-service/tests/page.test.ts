// The console page's data (ui/src/state.ts), read as an atom over an in-memory console client:
// the items as the contract decodes them, and connect's failures as the contract's own.
import assert from "node:assert/strict";

import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { test } from "vitest";

import { SignInRequired } from "../src/contracts.ts";
import { signInOf } from "../ui/src/sign-in.ts";
import { items } from "../ui/src/state.ts";

test("the page reads the default account's items through the contract", async () => {
  const console = fakeConsole(() => ({
    items: [{ id: "1", name: "First", price: 250 }],
    next_cursor: "more",
  }));
  const registry = console.registry();
  registry.mount(items);
  assert.deepEqual(
    await Effect.runPromise(AtomRegistry.getResult(registry, items)),
    { items: [{ id: "1", name: "First", price: 250 }], next_cursor: "more" }
  );
  assert.deepEqual(console.calls, [
    { functionId: "sample-service::items::list", payload: {} },
  ]);
});

test("an account that must sign in again arrives as SignInRequired, with its link", async () => {
  const console = fakeConsole(() => {
    throw typedFailure("sample-service::items::list", {
      _tag: "SignInRequired",
      account: "work",
      reason: "the token was revoked",
      service: "sample-service",
      sign_in_url:
        "https://example.com/connect/start?service=sample-service&account=work",
    });
  });
  const registry = console.registry();
  registry.mount(items);
  const error = await Effect.runPromise(
    Effect.flip(AtomRegistry.getResult(registry, items))
  );
  assert.ok(error instanceof SignInRequired);
  assert.equal(
    error.sign_in_url,
    "https://example.com/connect/start?service=sample-service&account=work"
  );
});

const signInRequired = (url: string) =>
  new SignInRequired({
    account: "work",
    reason: "the token was revoked",
    service: "sample-service",
    sign_in_url: url,
  });

test("the page links to an https sign-in, and says why it will not open a plain http one", () => {
  assert.deepEqual(
    signInOf(
      signInRequired(
        "https://example.com/connect/start?service=sample-service"
      ),
      "console.example.com"
    ),
    { href: "https://example.com/connect/start?service=sample-service" }
  );
  const refused = signInOf(
    signInRequired("http://example.com/connect/start?service=sample-service"),
    "console.example.com"
  );
  assert.ok(refused !== null && "why" in refused);
  assert.match(refused.why, /isn't an https address/u);
  assert.equal(
    signInOf(new Error("anything else"), "console.example.com"),
    null
  );
});
