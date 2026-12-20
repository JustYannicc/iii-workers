// A key whose service has no way to say whose it is: connect saves it unchecked, names the account
// by its name alone (never the provisional name a link starts with), and its first use says which
// it is: a request that goes through marks it working, and one the service refuses turns it to
// needing a new key, saying the status the service answered. Every answer says so until then.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { CurrentInvocation } from "iii-effect";
import { onTestFinished, test } from "vitest";

import type { Service } from "../src/contracts.ts";
import { listAccountsLive, requestLive } from "../src/functions.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { registerServiceLive } from "../src/services.ts";
import { asAccount, makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();

/** A key service that asks nobody's name: its keys are saved as they are, unchecked. */
const search: Service = {
  api: { base_url: provider.service.api.base_url },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  connecting: { key_from: { url: "https://search.example.com/keys" } },
  id: "search",
  name: "Search",
};

const asWorker = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.provideService(effect, CurrentInvocation, {
    caller: { function: undefined, invocation: undefined, worker: "search" },
    functionId: "connect::services::register",
    invocationId: "test",
    within: undefined,
  });

/** Links `key` on the page, uses it once, and answers the account before and after. */
const linkAndUse = async (key: string) => {
  const made = makeWorld();
  const opened = open(made);
  onTestFinished(opened.close);
  const exit = await opened.run(
    Effect.gen(function* firstUse() {
      yield* registerServiceLive.handler(search).pipe(asWorker);
      const linked = yield* linkNewKeyLive
        .handler({ key, service: "search" })
        .pipe(Effect.flatMap(asAccount));
      const used = yield* requestLive
        .handler({ method: "GET", path: "/api/things", service: "search" })
        .pipe(Effect.exit);
      const { accounts } = yield* listAccountsLive.handler({});
      return { after: accounts, linked, used };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  return exit.value;
};

test("a key its service cannot check is saved unchecked, named by the account's name alone", async () => {
  provider.keys.set("k-search-works", { email: "x@example.com", id: "u-x" });
  const { linked } = await linkAndUse("k-search-works");
  assert.equal(linked.status, "connected");
  assert.equal(linked.key_unchecked, true);
  assert.equal(linked.identity_unknown, true);
  assert.equal(linked.identity.name, linked.account);
  assert.doesNotMatch(linked.identity.name, /^new-/u);
});

test("its first request that goes through marks it working", async () => {
  provider.keys.set("k-search-good", { email: "y@example.com", id: "u-y" });
  const { after, used } = await linkAndUse("k-search-good");
  assert.ok(Exit.isSuccess(used), String(used));
  const [account] = after;
  assert.ok(account);
  assert.equal(account.status, "connected");
  assert.equal(account.key_unchecked, undefined, "it is known to work now");
  assert.equal(account.identity_unknown, true, "still nobody's name");
});

test("a key refused on its first use needs a new one, saying the status the service answered", async () => {
  const { after, used } = await linkAndUse("k-search-made-up");
  assert.ok(Exit.isFailure(used), "the request is refused");
  const [account] = after;
  assert.ok(account);
  assert.equal(account.status, "needs_sign_in");
  assert.equal(account.key_unchecked, undefined);
  assert.equal(
    account.reason,
    "Search refused the key on its first use (HTTP 401). Paste a new one."
  );
});
