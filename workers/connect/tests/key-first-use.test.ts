// A key whose service has no way to say whose it is: connect saves it unchecked, names the account
// by its name alone (never the provisional name a link starts with), and its first use says which
// it is: a request that goes through marks it working, and one the service refuses turns it to
// needing a new key, saying the status the service answered. Every answer says so until then.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { CurrentInvocation } from "iii-effect";
import { fakeConsole } from "iii-effect-ui/testing";
import { onTestFinished, test } from "vitest";

import {
  accountChanged,
  listAccounts,
  listServices,
  listClients,
} from "../src/contracts.ts";
import type { Service } from "../src/contracts.ts";
import { listAccountsLive, requestLive } from "../src/functions.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { listServicesLive, registerServiceLive } from "../src/services.ts";
import { shown, snapshot } from "../ui/src/state.ts";
import { asAccount, makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();

/** A key service that asks nobody's name: its keys are saved as they are, unchecked. */
const search: Service = {
  api: {
    base_url: provider.service.api.base_url,
    key_check: { paths: ["/api/things"] },
  },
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
    recognised: Effect.succeed("recognised" as const),
    within: undefined,
  });

/** Links `key` on the page, uses it once, and answers the account before and after. */
const linkAndUse = async (
  key: string,
  path = "/api/things",
  api = search.api
) => {
  const made = makeWorld();
  const opened = open(made);
  onTestFinished(opened.close);
  const exit = await opened.run(
    Effect.gen(function* firstUse() {
      yield* registerServiceLive.handler({ ...search, api }).pipe(asWorker);
      const linked = yield* linkNewKeyLive
        .handler({ key, service: "search" })
        .pipe(Effect.flatMap(asAccount));
      const used = yield* requestLive
        .handler({ method: "GET", path, service: "search" })
        .pipe(Effect.exit);
      const { accounts } = yield* listAccountsLive.handler({});
      return {
        after: accounts,
        linked,
        used,
        changes: made.events.slice(1).map((event) => event.status),
      };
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
  const { after, used, changes } = await linkAndUse("k-search-made-up");
  assert.deepEqual(changes, ["needs_sign_in"]);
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

test("the open page learns once when an unchecked key first works", async () => {
  const made = makeWorld();
  const { close, run } = open(made);
  onTestFinished(close);
  const key = "k-search-first-use";
  provider.keys.set(key, { email: "z@example.com", id: "u-z" });
  const start = await run(
    Effect.gen(function* link() {
      yield* registerServiceLive.handler(search).pipe(asWorker);
      yield* linkNewKeyLive.handler({ key, service: search.id });
      return yield* listServicesLive.handler({});
    })
  );
  assert.ok(Exit.isSuccess(start), String(start));
  const page = fakeConsole(async (id) => {
    if (id === listServices.id) {
      return start.value;
    }
    if (id === listClients.id) {
      return { clients: [] };
    }
    assert.equal(id, listAccounts.id);
    const listed = await run(listAccountsLive.handler({}));
    assert.ok(Exit.isSuccess(listed), String(listed));
    return listed.value;
  });
  const registry = page.registry();
  onTestFinished(registry.mount(shown));
  const read = async () =>
    await Effect.runPromise(
      AtomRegistry.getResult(registry, snapshot, { suspendOnWaiting: true })
    );
  const initial = await read();
  const [before] = initial.accounts;
  assert.ok(before?.key_unchecked);
  const linked = made.events.length;
  const request = requestLive.handler({
    method: "GET",
    path: "/api/things",
    service: search.id,
  });
  const first = await run(request);
  assert.ok(Exit.isSuccess(first), String(first));
  const event = made.events[linked];
  assert.ok(event, "the write announced the change");
  await page.fire(accountChanged.id, event);
  await read();
  const after = registry.get(shown).data?.accounts[0];
  assert.equal(after?.account, before.account);
  assert.equal(after?.key_unchecked, undefined);
  assert.equal(after?.status, "connected");
  const second = await run(request);
  assert.ok(Exit.isSuccess(second), String(second));
  assert.deepEqual(
    made.events
      .slice(linked)
      .map(({ account, status }) => ({ account, status })),
    [{ account: before.account, status: "connected" }]
  );
  const pastedAgain = await run(
    linkNewKeyLive
      .handler({ account: before.account, key, service: search.id })
      .pipe(Effect.flatMap(asAccount))
  );
  assert.ok(Exit.isSuccess(pastedAgain), String(pastedAgain));
  assert.equal(pastedAgain.value.key_unchecked, true);
});

test("a public path, an undeclared check and an unrelated 4xx leave the key unchecked", async () => {
  provider.keys.set("k-not-tested", { email: "x@example.com", id: "u-x" });
  const publicPath = await linkAndUse("k-made-up", "/open/headers");
  const undeclared = await linkAndUse("k-not-tested", "/api/things", {
    base_url: search.api.base_url,
  });
  const redirected = await linkAndUse("k-not-tested", "/api/hop", {
    ...search.api,
    key_check: { paths: ["/api/hop"] },
  });
  const missing = await linkAndUse("k-made-up", "/missing", {
    ...search.api,
    key_check: { paths: ["/missing"] },
  });
  for (const result of [publicPath, undeclared, missing, redirected]) {
    assert.ok(Exit.isSuccess(result.used));
    assert.equal(result.after[0]?.key_unchecked, true);
    assert.deepEqual(result.changes, []);
  }
});

test("a refusal in a 200 body never announces success", async () => {
  provider.slack = true;
  onTestFinished(() => {
    provider.slack = false;
  });
  const refusal = await linkAndUse("k-invalid", "/api/things", {
    ...search.api,
    token_refused: { field: "error", values: ["invalid_auth"] },
  });
  // A service that cannot say whose a key is has nothing to confirm a body's refusal with.
  assert.equal(refusal.after[0]?.key_unchecked, true);
  assert.deepEqual(refusal.changes, []);
  const failed = await linkAndUse("k-invalid", "/api/things", {
    ...search.api,
    failed: { field: "ok", equals: false },
  });
  assert.equal(failed.after[0]?.key_unchecked, true);
  assert.deepEqual(failed.changes, []);
});

test("only a service that declares the HTTP refusal asks for a new key", async () => {
  provider.wantsClientId = true;
  onTestFinished(() => {
    provider.wantsClientId = false;
  });
  const refused = await linkAndUse("k-invalid", "/api/things", {
    ...search.api,
    key_check: { paths: ["/api/things"], refused: [400, 403] },
  });
  assert.equal(refused.after[0]?.status, "needs_sign_in");
  assert.deepEqual(refused.changes, ["needs_sign_in"]);
  const unrelated = await linkAndUse("k-invalid");
  assert.equal(unrelated.after[0]?.key_unchecked, true);
  assert.deepEqual(unrelated.changes, []);
});

test("when a body must confirm acceptance, an unrelated 200 is inconclusive", async () => {
  const key = "k-needs-confirmation";
  provider.keys.set(key, { email: "x@example.com", id: "u-x" });
  const check = async (field: string) =>
    await linkAndUse(key, "/api/things", {
      ...search.api,
      key_check: {
        paths: ["/api/things"],
        accepted: { field, values: ["GET"] },
      },
    });
  const missing = await check("status");
  const other = await check("path");
  const yes = await check("method");
  assert.deepEqual(missing.changes, []);
  assert.deepEqual(other.changes, []);
  assert.deepEqual(yes.changes, ["connected"]);
});

test("a declared 403 is a refusal, while other services keep the key unchecked", async () => {
  provider.refusesInBody = true;
  onTestFinished(() => {
    provider.refusesInBody = false;
  });
  const refused = await linkAndUse("k-no-access", "/api/things", {
    ...search.api,
    key_check: { paths: ["/api/things"], refused: [400, 403] },
  });
  const unrelated = await linkAndUse("k-no-access");
  assert.deepEqual(refused.changes, ["needs_sign_in"]);
  assert.equal(unrelated.after[0]?.key_unchecked, true);
});
