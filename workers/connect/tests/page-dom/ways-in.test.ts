// @vitest-environment happy-dom
// A service with several ways in: one row, one list of accounts, and one choice at the top of the
// dialog, whatever kinds the ways are.
import assert from "node:assert/strict";

import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import { signInReadiness } from "../../src/contracts.ts";
import type { Account, ServiceEntry, Snapshot } from "../../ui/src/suites.ts";
import {
  answers,
  keyAccount,
  service,
  withReadiness,
} from "../service-answers.ts";
import { mountConnections, searchList } from "./connections-page.ts";
import {
  dialog,
  dialogButtons,
  dialogNow,
  dialogText,
  menuOf,
  pressInDialog,
  pressInMenu,
} from "./one-dialog.ts";

const APP: ServiceEntry = {
  ...service("shop-app", "Shop", "sign_in"),
  sign_in_by_code: true,
};
const SITE: ServiceEntry = {
  ...service("shop", "Shop website", "web"),
  connecting: { part_of: "shop-app" },
};
const KEY: ServiceEntry = {
  ...service("shop-key", "Shop calendar feed", "key"),
  connecting: { part_of: "shop-app" },
};

const account = (
  id: string,
  name: string,
  status: Account["status"] = "connected"
): Account => {
  const {
    identity_unknown: _unknown,
    key_unchecked: _unchecked,
    ...row
  } = keyAccount(id, name);
  return {
    ...row,
    identity: { id: `${id}:${name}`, name },
    named: true,
    proof: "proved",
    status,
  };
};

const draw = async ({
  accounts = [],
  ready = { ready: true },
}: {
  readonly accounts?: readonly Account[];
  readonly ready?: object;
} = {}) => {
  const reply = answers([]);
  const listed = [APP, SITE, KEY].map((each) => ({
    ...each,
    accounts: accounts.flatMap((row) =>
      row.service === each.id ? [row.account] : []
    ),
  }));
  const client = fakeConsole(
    withReadiness((id, payload) => {
      switch (id) {
        case "connect::services::list": {
          return { services: listed };
        }
        case "connect::accounts::list": {
          return { accounts };
        }
        case "connect::mcp-accounts::list": {
          return { services: [] };
        }
        case "connect::accounts::web-can-sign-in": {
          return ready;
        }
        case "connect::accounts::web-sign-in": {
          return {
            account: "work",
            attempt: "try-1",
            state: "signing_in",
            tab: "tab-1",
          };
        }
        case "connect::accounts::attempt": {
          return { service: SITE.id, state: "waiting" };
        }
        case "connect::accounts::link-new-key": {
          return { account: "main", service: KEY.id, status: "connected" };
        }
        default: {
          return reply(id, payload);
        }
      }
    })
  );
  const page = await mountConnections(client, { panels: true });
  const list = searchList(page.container);
  list.find("Shop");
  const calledWith = (id: string) =>
    client.calls.flatMap(({ functionId, payload }) =>
      functionId === id ? [payload] : []
    );
  await vi.waitFor(() => {
    assert.ok(calledWith(signInReadiness.id).length > 0);
  });
  return { calledWith, list: () => list.list(), page };
};

const pick = async (label: string, option: string) => {
  const trigger = dialog().querySelector<HTMLElement>(
    `[role="combobox"][aria-label="${label}"]`
  );
  assert.ok(trigger, dialogText());
  await act(async () => {
    trigger.click();
    await Promise.resolve();
  });
  const found = [
    ...document.querySelectorAll<HTMLElement>('[role="option"]'),
  ].find(({ textContent }) => textContent.startsWith(option));
  assert.ok(found, option);
  await act(async () => {
    found.click();
    await Promise.resolve();
  });
};

test("the ways are one row with one button, and their accounts one list that says which is which", async () => {
  const { list, page } = await draw({
    accounts: [
      account("shop-app", "home"),
      account("shop", "home", "needs_sign_in"),
    ],
  });
  const buttons = [...page.container.querySelectorAll("button")].filter(
    ({ textContent }) => textContent === "Add account"
  );
  assert.equal(buttons.length, 1);
  const lines = [...(list()?.querySelectorAll("li li") ?? [])].map(
    ({ textContent }) => textContent
  );
  assert.equal(lines.length, 2);
  assert.match(lines[0] ?? "", /^homeConnectedShopCheck now$/u);
  assert.match(lines[1] ?? "", /^homeNeeds sign-inShop website/u);
});

test("the choice comes first, and nothing starts before the person picked", async () => {
  const { calledWith, page } = await draw();
  await page.press("Add account for Shop");
  assert.match(dialogText(), /How to connect/u);
  assert.deepEqual(calledWith("connect::accounts::code-sign-in"), []);
  await pick("How to connect", "Shop calendar feed");
  assert.ok(dialog().querySelector('input[type="password"]'));
  assert.deepEqual(calledWith("connect::accounts::web-sign-in"), []);
  await pick("How to connect", "Shop website");
  assert.equal(dialog().querySelector('input[type="password"]'), null);
  assert.deepEqual(calledWith("connect::accounts::web-sign-in"), []);
  await pressInDialog("Sign in");
  assert.deepEqual(calledWith("connect::accounts::web-sign-in"), [
    { service: "shop" },
  ]);
  assert.equal(dialogNow(), undefined);
  assert.equal(page.button("I'm signed in to Shop website").disabled, false);
});

test("a website of an app is added for one of its accounts, at the address picked", async () => {
  const { calledWith, page } = await draw({
    ready: {
      apps: [{ account: "work" }, { account: "home", website: "home" }],
      homes: ["https://shop.example.com", "https://shop.example.org"],
      ready: true,
    },
  });
  await page.press("Add account for Shop");
  await pick("How to connect", "Shop website");
  await pick("Website", "https://shop.example.org");
  await pressInDialog("Sign in");
  assert.deepEqual(calledWith("connect::accounts::web-sign-in"), [
    {
      app_account: "work",
      origin: "https://shop.example.org",
      service: "shop",
    },
  ]);
});

test("a website of an app nobody signed in to says so, and the other ways stay open", async () => {
  const { page } = await draw({ ready: { apps: [], ready: true } });
  await page.press("Add account for Shop");
  await pick("How to connect", "Shop website");
  assert.match(dialogText(), /Sign in to the app first\./u);
  assert.deepEqual(dialogButtons(), ["Close", "How to connect", "Cancel"]);
  await pick("How to connect", "Shop calendar feed");
  assert.ok(dialogButtons().includes("Connect"));
});

test("an account signs in again its own way, never another account of the same name", async () => {
  const { calledWith, page } = await draw({
    accounts: [
      account("shop-app", "home"),
      account("shop", "home", "needs_sign_in"),
    ],
  });
  await page.press("Sign in again: home at Shop website");
  assert.equal(dialogNow(), undefined);
  assert.deepEqual(calledWith("connect::accounts::web-sign-in"), [
    { account: "home", again: true, service: "shop" },
  ]);
  assert.deepEqual(calledWith("connect::accounts::code-sign-in"), []);
});

test("an account's menu acts on its own way in", async () => {
  const only = account("shop", "home");
  const { calledWith, page } = await draw({ accounts: [only] });
  const entries = await menuOf(page.press, "home at Shop website");
  assert.ok(entries.includes("Sign in again"));
  await pressInMenu(page.press, "home at Shop website", "Remove");
  assert.match(dialogText(), /doesn't sign you out at Shop website/u);
  await pressInDialog("Cancel");
  assert.deepEqual(calledWith("connect::accounts::remove"), []);
});

test("a way in through an OAuth app asks for its site and app, and one beside it for its key", async () => {
  const board = service("board", "Board", "sign_in");
  const at = "https://engine.example.com/connect/callback";
  const client = {
    accounts_bound: [],
    redirect_uri: at,
    secret_set: true,
    services: ["board"],
    state: "set",
    suite: "board",
  } as const;
  const clients: Snapshot["clients"] = [
    {
      ...client,
      client_id: "east-id",
      client_ref: "east",
      default: true,
      name: "East app",
      site: "east",
    },
    {
      ...client,
      client_id: "west-id",
      client_ref: "west",
      default: true,
      name: "West app",
      site: "west",
    },
  ];
  const starts: unknown[] = [];
  const pending = Promise.withResolvers<object>();
  const reply = answers([]);
  const page = await mountConnections(
    fakeConsole(
      withReadiness((id, payload) => {
        switch (id) {
          case "connect::services::list": {
            return {
              services: [
                { ...board, site: "Subdomain", site_kind: "label" },
                {
                  ...service("board-key", "Board feed", "key"),
                  connecting: { part_of: "board" },
                },
              ],
            };
          }
          case "connect::accounts::list": {
            return { accounts: [] };
          }
          case "connect::clients::list": {
            return { clients };
          }
          case "connect::mcp-accounts::list": {
            return { services: [] };
          }
          case "connect::accounts::sign-in-tab": {
            starts.push(payload);
            // Not answered: what is asked is what matters here.
            return pending.promise;
          }
          default: {
            return reply(id, payload);
          }
        }
      })
    )
  );
  await vi.waitFor(() => {
    page.button("Add account for Board");
  });
  await page.press("Add account for Board");
  assert.match(dialogText(), /How to connect.*Subdomain.*OAuth app/u);
  // The key's form has nothing of the app's, and back again the app's has all of it.
  await pick("How to connect", "Board feed");
  assert.doesNotMatch(dialogText(), /Subdomain|OAuth app/u);
  await pick("How to connect", "Board");
  const site = [...dialog().querySelectorAll("label")].find(
    ({ textContent }) => textContent === "Subdomain"
  )?.control;
  assert.ok(site instanceof HTMLInputElement);
  act(() => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(site, "west");
    site.dispatchEvent(new Event("input", { bubbles: true }));
  });
  assert.match(dialogText(), /West app/u);
  await pressInDialog("Edit");
  assert.match(dialogText(), /Edit West app/u);
  await pressInDialog("Back");
  assert.match(dialogText(), /How to connect/u);
  await pressInDialog("Sign in");
  await vi.waitFor(() => {
    assert.partialDeepStrictEqual(starts.at(-1), {
      client_ref: "west",
      service: "board",
      site: "west",
    });
  });
});
