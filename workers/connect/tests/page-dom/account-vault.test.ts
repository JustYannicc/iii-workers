// @vitest-environment happy-dom
// An account an agent connected from the person's password vault says so on its row, with the item's
// name. Connect answers those names in a read of its own, so the page shows its lists without it too.
import assert from "node:assert/strict";

import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import { accountChanged, linkNewKey } from "../../src/contracts.ts";
import { accountsFrom } from "../../ui/src/one-flow/from-rows.ts";
import { catalogue } from "../../ui/src/service-list.ts";
import { linkKeyHere, pastedOnce, vaultAccounts } from "../../ui/src/state.ts";
import { suitesOf } from "../../ui/src/suites.ts";
import type { Account } from "../../ui/src/suites.ts";
import {
  answers,
  keyAccount,
  service,
  withReadiness,
} from "../service-answers.ts";
import { mountConnections } from "./connections-page.ts";
import { lineOf } from "./flow-dom.ts";

const FROM_VAULT = "connect::accounts::from-vault";
const LINE =
  /Connected by an agent with “Exa API key” from your password vault\./u;

const account = (name: string): Account => ({
  ...keyAccount("exa", name),
  default: name === "work",
  named: true,
  proof: "proved",
});

/** The page with two keys of one service; `asked` is what connect says of the vault. */
const opened = async (asked: () => object) => {
  const reply = answers([]);
  const client = fakeConsole(
    withReadiness((id, payload) => {
      switch (id) {
        case FROM_VAULT: {
          return asked();
        }
        case "connect::services::list": {
          return {
            services: [
              { ...service("exa", "Exa", "key"), accounts: ["work", "home"] },
            ],
          };
        }
        case "connect::accounts::list": {
          return { accounts: [account("work"), account("home")] };
        }
        case "connect::connections::list": {
          return { tools: [], workers: [] };
        }
        case "connect::mcp-accounts::list":
        case "connect::steps::list": {
          return { services: [] };
        }
        default: {
          return reply(id, payload);
        }
      }
    })
  );
  const { container } = await mountConnections(client);
  const says = (name: string) => lineOf(container, name).textContent;
  await vi.waitFor(() => {
    assert.match(says("work"), /Connected/u);
  });
  return { client, says };
};

test("the row names the vault item an agent connected it with, until the person gives another key", async () => {
  // One of the same name at another service is another account.
  let accounts = [
    { account: "work", item: "Exa API key", service: "exa" },
    { account: "home", item: "Tasks token", service: "tasks" },
  ];
  const { client, says } = await opened(() => ({ accounts }));
  await vi.waitFor(() => {
    assert.match(says("work"), LINE);
  });
  assert.doesNotMatch(says("home"), /password vault/u);
  accounts = [];
  await act(async () => {
    await client.fire(accountChanged.id, {});
  });
  await vi.waitFor(() => {
    assert.doesNotMatch(says("work"), /password vault/u);
  });
});

test("the accounts are shown when connect can't say which came from the vault", async () => {
  const { says } = await opened(() => {
    throw new Error("no answer");
  });
  assert.match(says("home"), /Connected/u);
  assert.doesNotMatch(says("work"), /password vault/u);
});

test("a line that could not be read again goes: the key may be another by now", async () => {
  const down = { now: false };
  const { client, says } = await opened(() => {
    if (down.now) {
      throw new Error("no answer");
    }
    return {
      accounts: [{ account: "work", item: "Exa API key", service: "exa" }],
    };
  });
  await vi.waitFor(() => {
    assert.match(says("work"), LINE);
  });
  down.now = true;
  await act(async () => {
    await client.fire(accountChanged.id, {});
  });
  await vi.waitFor(() => {
    assert.doesNotMatch(says("work"), /password vault/u);
  });
  assert.match(says("work"), /Connected/u);
});

test("a key the person pasted has the names read again, though nobody was told of it", async () => {
  const reply = answers([]);
  const client = fakeConsole((id, payload) =>
    id === linkNewKey.id ? account("work") : reply(id, payload)
  );
  const registry = client.registry();
  registry.mount(vaultAccounts);
  await Effect.runPromise(AtomRegistry.getResult(registry, vaultAccounts));
  const reads = () =>
    client.calls.filter(({ functionId }) => functionId === FROM_VAULT).length;
  assert.equal(reads(), 1);
  const [suite] = suitesOf([service("exa", "Exa", "key")], []);
  assert.ok(suite);
  registry.set(linkKeyHere, {
    key: pastedOnce("example-key"),
    service: "exa",
    suite,
  });
  await Effect.runPromise(
    AtomRegistry.getResult(registry, linkKeyHere, { suspendOnWaiting: true })
  );
  await vi.waitFor(() => {
    assert.equal(reads(), 2);
  });
});

test("an account of another way into a service says it too", () => {
  const { rows } = catalogue(
    {
      accounts: [account("work")],
      clients: [],
      services: [
        service("exa-app", "Exa app", "sign_in"),
        {
          ...service("exa", "Exa", "key"),
          accounts: ["work"],
          connecting: { part_of: "exa-app" },
        },
      ],
    },
    [],
    [],
    undefined,
    undefined,
    [],
    [],
    [],
    [{ account: "work", item: "Exa API key", service: "exa" }]
  );
  const ways = rows.flatMap(({ suites }) =>
    suites.flatMap(({ otherWays = [] }) => otherWays)
  );
  assert.match(
    ways
      .flatMap(accountsFrom)
      .flatMap(({ about = [] }) => about)
      .join(" "),
    LINE
  );
});
