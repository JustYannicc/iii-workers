// Link through the page's atom and the real handler. Only the console transport,
// the engine's stores and the service issuing tokens are stand-ins.
import assert from "node:assert/strict";

import { Effect, ManagedRuntime, Schema } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { fakeConsole } from "iii-effect-ui/testing";
import { onTestFinished, test } from "vitest";

import { findAccount, services } from "../src/accounts.ts";
import { linkNewKey, listServices } from "../src/contracts.ts";
import type { Service } from "../src/contracts.ts";
import { listAccountsLive } from "../src/functions.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { listServicesLive } from "../src/services.ts";
import { NOT_CONNECTED } from "../ui/src/failure-words.ts";
import { accountsFrom } from "../ui/src/one-flow/from-rows.ts";
import { linkKeyHere, pastedOnce, problems } from "../ui/src/state.ts";
import { suitesOf } from "../ui/src/suites.ts";
import { makeWorld } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const fleet: Service = {
  api: provider.service.api,
  auth: {
    token_endpoint: `${provider.service.api.base_url}/token`,
    type: "client_credentials",
  },
  id: "fleet",
  identity: { id: "id", name: "email", path: "/api/me" },
  name: "Fleet",
};
const notes: Service = {
  api: provider.service.api,
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  id: "notes",
  name: "Notes",
};

const listed = async () => {
  const world = makeWorld();
  const runtime = ManagedRuntime.make(world.layer);
  onTestFinished(async () => {
    await runtime.dispose();
  });
  await runtime.runPromise(services.set(fleet.id, fleet));
  await runtime.runPromise(services.set(notes.id, notes));
  const answer = await runtime.runPromise(listServicesLive.handler({}));
  const list = Schema.decodeUnknownSync(listServices.output)(answer);
  return { list, runtime, world };
};

test("only the client asks for a user and labels the secret in services::list", async () => {
  const { list } = await listed();
  const client = list.services.find(({ id }) => id === fleet.id);
  const plain = list.services.find(({ id }) => id === notes.id);
  assert.equal(client?.takes, "key");
  assert.deepEqual(client?.key_labels, {
    user: "Client ID",
    key: "Client secret",
  });
  assert.ok(plain && !("key_labels" in plain));
});

test("a first link through linkKeyHere mints a token and a new secret alone keeps the client ID", async () => {
  const { list, runtime, world } = await listed();
  const suite = suitesOf(list.services, []).find(({ id }) => id === fleet.id);
  assert.ok(suite);
  const person = { email: "ada@example.com", id: "ada" };
  const user = "client-7";
  const sent: (string | undefined)[] = [];
  const client = fakeConsole(async (id, payload) => {
    assert.equal(id, linkNewKey.id);
    const input = Schema.decodeUnknownSync(linkNewKey.input)(payload);
    sent.push(input.user);
    return await runtime.runPromise(linkNewKeyLive.handler(input));
  });
  const registry = client.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  const paste = async (account?: string) => {
    const secret = crypto.randomUUID();
    provider.clients.set(user, { person, secret });
    const key = pastedOnce(secret);
    registry.set(linkKeyHere, {
      key,
      service: fleet.id,
      suite,
      ...(account === undefined ? { user } : { account }),
    });
    await Effect.runPromise(
      AtomRegistry.getResult(registry, linkKeyHere, { suspendOnWaiting: true })
    );
    assert.ok(key.value === undefined);
    assert.deepEqual(registry.get(problems), {});
    const record = await runtime.runPromise(findAccount(fleet.id, account));
    assert.equal(record.identity.id, person.id);
    assert.equal(record.status, "connected");
    assert.equal(record.user, user);
    assert.ok([...world.secrets.values()].includes(secret));
    assert.ok(!JSON.stringify(record).includes(secret));
    return record.account;
  };
  const before = provider.machineTokens;
  const account = await paste();
  assert.equal(provider.machineTokens, before + 1);
  assert.equal(await paste(account), account);
  assert.deepEqual(sent, [user, undefined]);
  assert.equal(provider.machineTokens, before + 2);
});

test("a client whose service names nobody is connected once the service gave it a token", async () => {
  const world = makeWorld();
  const runtime = ManagedRuntime.make(world.layer);
  onTestFinished(async () => {
    await runtime.dispose();
  });
  const { identity: _nobody, ...unnamed } = fleet;
  await runtime.runPromise(services.set(fleet.id, unnamed));
  const secret = crypto.randomUUID();
  const user = "client-8";
  provider.clients.set(user, {
    person: { email: "ada@example.com", id: "ada" },
    secret,
  });
  const give = async (key: string) =>
    await runtime.runPromise(
      linkNewKeyLive.handler({ key, service: fleet.id, user }).pipe(
        Effect.match({
          onFailure: (failed) => failed._tag,
          onSuccess: () => "linked",
        })
      )
    );
  assert.equal(await give(crypto.randomUUID()), "SignInFailed");
  assert.equal(await give(secret), "linked");
  const listedServices = await runtime.runPromise(listServicesLive.handler({}));
  const { accounts } = await runtime.runPromise(listAccountsLive.handler({}));
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0]?.identity_unknown, true);
  assert.equal(accounts[0]?.key_unchecked, undefined);
  // The service gave the client a token as it was linked: that is the check.
  assert.equal(accounts[0]?.proof, "proved");
  const [suite] = suitesOf(listedServices.services, accounts);
  assert.ok(suite);
  assert.equal(accountsFrom(suite)[0]?.status.state, "connected");
});

test("replacing a client asks the service again, whatever token is still held", async () => {
  const world = makeWorld();
  const runtime = ManagedRuntime.make(world.layer);
  onTestFinished(async () => {
    await runtime.dispose();
  });
  const { identity: _nobody, ...unnamed } = fleet;
  await runtime.runPromise(services.set(fleet.id, unnamed));
  const key = crypto.randomUUID();
  const user = "client-9";
  provider.clients.set(user, {
    person: { email: "ada@example.com", id: "ada" },
    secret: key,
  });
  const give = async (input: typeof linkNewKey.input.Type) =>
    await runtime.runPromise(
      linkNewKeyLive.handler(input).pipe(
        Effect.match({
          onFailure: (failed) => failed._tag,
          onSuccess: () => "linked",
        })
      )
    );
  const first = { key, service: fleet.id, user };
  assert.equal(await give(first), "linked");
  const { account } = await runtime.runPromise(
    findAccount(fleet.id, undefined)
  );
  const again = { ...first, account };
  const minted = provider.machineTokens;
  assert.equal(await give(again), "linked");
  assert.equal(provider.machineTokens, minted + 1);
  // The same secret with an id the service does not know.
  assert.equal(await give({ ...again, user: "nobody" }), "SignInFailed");
  // The very same client, revoked at the service since.
  provider.clients.delete(user);
  assert.equal(await give(again), "SignInFailed");
  const after = await runtime.runPromise(findAccount(fleet.id, account));
  assert.equal(after.user, user);
});

test.each([
  { service: fleet.id, retry: "Paste the client secret again." },
  { service: notes.id, retry: "Paste the key again." },
])(
  "an offline link for $service sends nothing and clears the paste",
  async ({ service, retry }) => {
    const { list } = await listed();
    const suite = suitesOf(list.services, []).find(({ id }) => id === service);
    assert.ok(suite);
    const client = fakeConsole(() => null, { state: "disconnected" });
    const registry = client.registry();
    onTestFinished(() => {
      registry.dispose();
    });
    const key = pastedOnce(crypto.randomUUID());
    const given = { key, service, suite };
    registry.set(
      linkKeyHere,
      service === fleet.id ? { ...given, user: "client-7" } : given
    );
    await Effect.runPromise(
      AtomRegistry.getResult(registry, linkKeyHere, { suspendOnWaiting: true })
    );
    assert.equal(client.calls.length, 0);
    assert.ok(key.value === undefined);
    assert.equal(registry.get(problems)[service], `${NOT_CONNECTED} ${retry}`);
  }
);
