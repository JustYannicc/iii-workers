import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";

import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Struct from "effect/Struct";
import { fakeConsole } from "iii-effect-ui/testing";
import { test } from "vitest";

import { canReconnect } from "../ui/src/declared.ts";
import { keeperShown, CHECK_NOW, checkKeeper } from "../ui/src/keeper.ts";
import { accountTitle, noteOf } from "../ui/src/look.ts";
import { statusFrom } from "../ui/src/one-flow/account-status.ts";
import { catalogue } from "../ui/src/service-list.ts";
import {
  canSignInHere,
  installations,
  installed,
  checkInstalledVault,
} from "../ui/src/state.ts";
import { stepRows } from "../ui/src/steps-state.ts";
import { stepAccountTitle } from "../ui/src/steps.ts";
import { retryable, suitesOf } from "../ui/src/suites.ts";
import { tabsOf, countsOf } from "../ui/src/tally.ts";
import {
  answers,
  apps,
  chat,
  listed,
  keyAccount,
  service,
  vault,
} from "./service-answers.ts";

test("web placeholders are not identities, and an explicit key alias can resemble a generated label", () => {
  const web = Struct.omit(keyAccount("luma", "main"), [
    "identity_unknown",
    "key_unchecked",
  ]);
  for (const identity of [
    { id: "luma:main", name: "main" },
    { id: "luma:main", name: "Other" },
  ]) {
    const [suite] = suitesOf(
      [service("luma", "Luma", "web")],
      [{ ...web, identity }]
    );
    assert.deepEqual(suite?.accounts.map(accountTitle), [{ title: "Luma" }]);
  }
  const [exa] = suitesOf(
    [service("exa", "Exa", "key")],
    [{ ...keyAccount("exa", "exa-2"), named: true }]
  );
  assert.deepEqual(exa?.accounts.map(accountTitle), [{ title: "exa-2" }]);
});

// Home Assistant names an installation by its location name, the same value as its id
// (workers/home-assistant/src/service.ts), so that pair is a real name, not a placeholder.
test("a vendor identity whose id equals its name keeps that name", () => {
  // Connect makes a key's label from the vendor's name, so "cabin" is both the label
  // and the identity; that pair is still the vendor's own name.
  const places = ["Home", "cabin"].map((place) => ({
    ...Struct.omit(keyAccount("home-assistant", place.toLowerCase()), [
      "identity_unknown",
      "key_unchecked",
    ]),
    identity: { id: place, name: place },
  }));
  const [suite] = suitesOf(
    [service("home-assistant", "Home Assistant", "key")],
    places
  );
  assert.deepEqual(
    suite?.accounts
      .map(accountTitle)
      .map(({ title }) => title)
      .toSorted(),
    ["Home", "cabin"]
  );
});

test("a saved Maps member slug with a provisional identity is called Google Maps", () => {
  const { identity_unknown: _unknown, ...saved } = keyAccount(
    "google-maps",
    "google-maps-air-quality"
  );
  const members = listed.services.filter(
    (entry) => entry.suite === "google-maps"
  );
  for (const account of [
    saved,
    { ...saved, identity_unknown: true as const },
  ]) {
    const [suite] = suitesOf(members, [
      { ...account, services: members.map(({ id }) => id) },
    ]);
    assert.deepEqual(suite?.accounts.map(accountTitle), [
      { title: "Google Maps" },
    ]);
  }
});

const member = (name: string) => ({
  ...service(name, name, "sign_in"),
  suite: "group",
  suite_name: "Group",
});
test("a mixed suite starts with an available member and never offers Turn on for a blocked member", () => {
  const [suite] = suitesOf(
    [
      { ...member("a"), connecting: { not_yet: "Later." } },
      member("b"),
      member("c"),
    ],
    [{ ...keyAccount("group"), services: ["c"] }]
  );
  assert.equal(suite?.connect.input.service, "b");
  assert.deepEqual(
    suite?.accounts[0]?.turnOn.map(({ service: id }) => id),
    ["b"]
  );
});

test("an app that cannot be connected here appears under All alone", () => {
  const { rows } = catalogue(
    { ...listed, services: [], unserved: [] },
    [],
    [{ worker: "withings", needs: ["account"] }],
    undefined
  );
  const tabs = tabsOf(rows);
  assert.deepEqual(countsOf(tabs), {
    all: 1,
    attention: 0,
    connected: 0,
    available: 0,
  });
});

test("the page reads step display names and AWS cannot start in a private tab", async ({
  onTestFinished,
}) => {
  const reply = answers(apps);
  const client = fakeConsole((id, payload) =>
    id === "connect::steps::list"
      ? {
          services: [
            {
              ...chat,
              accounts: [
                {
                  account: "main",
                  name: "",
                  status: "connected",
                  display_name: "Chat 2",
                },
              ],
            },
          ],
        }
      : reply(id, payload)
  );
  const registry = client.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  const result = await Effect.runPromise(
    AtomRegistry.getResult(registry, stepRows)
  );
  const account = result.services[0]?.accounts[0];
  assert.ok(account);
  assert.deepEqual(stepAccountTitle(account, "Chat"), { title: "Chat 2" });
  const ready = await Effect.runPromise(
    AtomRegistry.getResult(registry, canSignInHere)
  );
  assert.equal(ready.get("aws")?.ready, false);
  assert.match(ready.get("aws")?.why ?? "", /new tab/u);
});

test("a failed keeper read retains one vault row until Check now succeeds", async ({
  onTestFinished,
}) => {
  const reply = answers([{ worker: vault.worker, needs: vault.needs }]);
  const client = fakeConsole((id, payload) => {
    if (
      id === "connect::keeper::status" &&
      !isDeepStrictEqual(payload, CHECK_NOW)
    ) {
      throw new Error("unavailable");
    }
    return reply(id, payload);
  });
  const registry = client.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  registry.mount(installations);
  await Effect.runPromise(AtomRegistry.getResult(registry, installed));
  await assert.rejects(
    Effect.runPromise(AtomRegistry.getResult(registry, keeperShown))
  );
  const { apps: older, keeper } = registry.get(installations);
  const { rows } = catalogue(listed, [], older, keeper);
  assert.deepEqual(
    tabsOf(rows).attention.map((row) => [
      row.name,
      row.apps[0]?.status?.state,
      row.apps.length,
    ]),
    [["1Password", "cant_check", 1]]
  );
  registry.set(checkKeeper, CHECK_NOW);
  await Effect.runPromise(
    AtomRegistry.getResult(registry, keeperShown, { suspendOnWaiting: true })
  );
  assert.equal(registry.get(installations).keeper?.state, "working");
});

test("the installed vault refreshes on a secrets keeper change without an extra probe", async ({
  onTestFinished,
}) => {
  const workers = [vault];
  const client = fakeConsole(answers(workers));
  const registry = client.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  registry.mount(installations);
  const read = async () =>
    await Effect.runPromise(
      AtomRegistry.getResult(registry, installed, { suspendOnWaiting: true })
    );
  const before = await read();
  assert.equal(before.workers[0]?.status?.state, "needs_attention");
  workers[0] = { ...vault, status: { state: "working" } };
  await client.fire("connect::keeper::on-settings-changed");
  const after = await read();
  assert.equal(after.workers[0]?.status?.state, "working");
  assert.equal(
    client.calls.filter(
      ({ functionId }) => functionId === "connect::keeper::status"
    ).length,
    0
  );
});

// A fresh answer replaces the cached state only until anything changes: a later keeper
// change is newer information, so the listing's own state shows again.
test("a fresh vault answer stops overriding the listing after a keeper change", async ({
  onTestFinished,
}) => {
  const workers = [{ ...vault, status: { state: "needs_attention" as const } }];
  const reply = answers(workers);
  const client = fakeConsole(reply);
  const registry = client.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  registry.mount(installations);
  await Effect.runPromise(AtomRegistry.getResult(registry, installed));
  registry.set(checkInstalledVault, undefined);
  await Effect.runPromise(
    AtomRegistry.getResult(registry, checkInstalledVault, {
      suspendOnWaiting: true,
    })
  );
  await Effect.runPromise(
    AtomRegistry.getResult(registry, installed, { suspendOnWaiting: true })
  );
  assert.equal(registry.get(installations).apps[0]?.status?.state, "working");
  await client.fire("connect::keeper::on-settings-changed");
  await Effect.runPromise(
    AtomRegistry.getResult(registry, installed, { suspendOnWaiting: true })
  );
  assert.equal(
    registry.get(installations).apps[0]?.status?.state,
    "needs_attention"
  );
});

// A second check that fails leaves the last success as the read's value; that old
// answer must not keep overriding what the listing now says.
test("a failed second check drops the fresh override", async ({
  onTestFinished,
}) => {
  const workers = [{ ...vault, status: { state: "needs_attention" as const } }];
  const reply = answers(workers);
  let checks = 0;
  const client = fakeConsole((id, payload) => {
    if (id === "connect::keeper::status") {
      checks += 1;
      if (checks > 1) {
        throw new Error("the bus dropped it");
      }
    }
    return reply(id, payload);
  });
  const registry = client.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  registry.mount(installations);
  const check = async () => {
    registry.set(checkInstalledVault, undefined);
    await Effect.runPromise(
      AtomRegistry.getResult(registry, checkInstalledVault, {
        suspendOnWaiting: true,
      })
    );
    await Effect.runPromise(
      AtomRegistry.getResult(registry, installed, { suspendOnWaiting: true })
    );
  };
  await Effect.runPromise(AtomRegistry.getResult(registry, installed));
  await check();
  assert.equal(registry.get(installations).apps[0]?.status?.state, "working");
  await check();
  assert.equal(
    registry.get(installations).apps[0]?.status?.state,
    "needs_attention"
  );
});

// Without a status of the app's own, the row is drawn from the keeper read, which the
// same fresh check updates.
test("the fresh check updates a row drawn from the keeper read", async ({
  onTestFinished,
}) => {
  const { status: _status, ...bare } = vault;
  const reply = answers([bare]);
  const client = fakeConsole((id, payload) =>
    id === "connect::keeper::status" && isDeepStrictEqual(payload, CHECK_NOW)
      ? {
          keeper: "onepassword",
          reason: "vault_not_found",
          state: "needs_attention",
        }
      : reply(id, payload)
  );
  const registry = client.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  registry.mount(installations);
  await Effect.runPromise(AtomRegistry.getResult(registry, installed));
  registry.set(checkInstalledVault, undefined);
  await Effect.runPromise(
    AtomRegistry.getResult(registry, checkInstalledVault, {
      suspendOnWaiting: true,
    })
  );
  const shownKeeper = await Effect.runPromise(
    AtomRegistry.getResult(registry, keeperShown, { suspendOnWaiting: true })
  );
  assert.equal(shownKeeper.state, "needs_attention");
});

test("Reconnect never enables an available member when all enabled members are blocked", () => {
  const blocked = {
    ...member("a"),
    connecting: { not_yet: "A needs a new sign-in method." },
  };
  const account = { ...keyAccount("group", "work"), services: ["a"] };
  const [suite] = suitesOf([blocked, member("b")], [account]);
  const row = suite?.accounts[0];
  assert.ok(suite && row);
  assert.equal(row.again, undefined);
  assert.equal(noteOf(suite, row), blocked.connecting.not_yet);
  assert.equal(canReconnect(suite, row), false);
  // It says why, with no sign-in to press.
  assert.equal(statusFrom(suite, row).said, blocked.connecting.not_yet);
  assert.notEqual(statusFrom(suite, row).fix?.does, "sign-in");
  assert.deepEqual(
    row.turnOn.map((item) => item.action.input),
    [{ account: "work", service: "b" }]
  );
  const [mixed] = suitesOf(
    [blocked, member("b"), member("c")],
    [{ ...account, services: ["a", "c"] }]
  );
  const enabled = mixed?.accounts[0];
  assert.ok(mixed && enabled);
  assert.equal(canReconnect(mixed, enabled), true);
  assert.deepEqual(enabled.again?.input, {
    account: "work",
    service: "c",
    again: true,
  });
  assert.deepEqual(
    enabled.turnOn.map((item) => item.action.input),
    [{ account: "work", service: "b" }]
  );
});

// The listing keeps a cached status (onepassword remembers a vault for ten minutes),
// so a fresh check that disagrees must win, or a vanished vault reads Connected.
test("a fresh vault failure wins over a cached working listing", async ({
  onTestFinished,
}) => {
  const cached = { ...vault, status: { state: "working" as const } };
  const reply = answers([cached]);
  const client = fakeConsole((id, payload) =>
    id === "connect::keeper::status"
      ? {
          keeper: "onepassword",
          reason: "vault_not_found",
          state: "needs_attention",
        }
      : reply(id, payload)
  );
  const registry = client.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  registry.mount(installations);
  await Effect.runPromise(AtomRegistry.getResult(registry, installed));
  registry.set(checkInstalledVault, undefined);
  await Effect.runPromise(
    AtomRegistry.getResult(registry, checkInstalledVault, {
      suspendOnWaiting: true,
    })
  );
  await Effect.runPromise(
    AtomRegistry.getResult(registry, installed, { suspendOnWaiting: true })
  );
  const [shownApp] = registry.get(installations).apps;
  assert.deepEqual(shownApp?.status, {
    state: "needs_attention",
    said: "Check the vault name or ID in settings.",
  });
});

test("Check now asks for a fresh keeper check before re-reading installed availability", async ({
  onTestFinished,
}) => {
  const workers = [vault];
  const reply = answers(workers);
  const client = fakeConsole((id, payload) => {
    if (id === "connect::keeper::status") {
      assert.deepEqual(payload, CHECK_NOW);
      workers[0] = { ...vault, status: { state: "working" } };
    }
    return reply(id, payload);
  });
  const registry = client.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  registry.mount(installations);
  await Effect.runPromise(AtomRegistry.getResult(registry, installed));
  registry.set(checkInstalledVault, undefined);
  const checked = await Effect.runPromise(
    AtomRegistry.getResult(registry, checkInstalledVault, {
      suspendOnWaiting: true,
    })
  );
  assert.equal(checked, true);
  const refreshed = await Effect.runPromise(
    AtomRegistry.getResult(registry, installed, { suspendOnWaiting: true })
  );
  assert.equal(refreshed.workers[0]?.status?.state, "working");
  assert.deepEqual(
    client.calls.map(({ functionId }) => functionId),
    [
      "connect::connections::list",
      "connect::keeper::status",
      "connect::connections::list",
    ]
  );
});

test("Try again is offered only while the waiting service may still start", () => {
  const retry = {
    input: { account: "main", service: "aws" },
    kind: "sign-in" as const,
  };
  const aws = service("aws", "AWS", "sign_in");
  assert.deepEqual(retryable(retry, [aws]), retry);
  assert.equal(
    retryable(retry, [
      { ...aws, connecting: { not_yet: "The sign-in isn't ready yet." } },
    ]),
    undefined
  );
  assert.equal(retryable(retry, []), undefined);
  assert.equal(retryable(undefined, [aws]), undefined);
});
