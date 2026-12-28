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
  connecting: { adds: "refunds", part_of: "shop-app" },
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
  removal,
}: {
  readonly accounts?: readonly Account[];
  /** What a removal is answered with, once it is. */
  readonly removal?: Promise<object>;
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
        case "connect::accounts::remove": {
          return removal ?? reply(id, payload);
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

test("a website signed in for an account is one entry with it, which says what it is for", async () => {
  const { calledWith, list, page } = await draw({
    accounts: [
      account("shop-app", "home"),
      {
        ...account("shop", "home", "needs_sign_in"),
        app_account: "home",
        default: true,
      },
    ],
    ready: { apps: [{ account: "home", website: "home" }], ready: true },
  });
  const entries = [
    ...(list()?.querySelectorAll(
      "li > section > div > ul > li, section ul > li"
    ) ?? []),
  ].filter((line) => line.parentElement?.closest("li li") === null);
  assert.equal(entries.length, 1);
  const text = entries[0]?.textContent ?? "";
  // The account's name once, and no way in beside it: the row says Shop already.
  assert.match(
    text,
    /^homeConnectedCheck nowShop websiteNeeds sign-inFor refunds\./u
  );
  assert.equal(text.split("home").length, 2);
  await page.press("Sign in again: home at Shop website");
  assert.deepEqual(calledWith("connect::accounts::web-sign-in"), [
    { account: "home", again: true, service: "shop" },
  ]);
  const entriesOf = await menuOf(page.press, "home at Shop website");
  assert.ok(entriesOf.includes("Remove"));
});

test("an account without its website offers it on its own line, for that account alone", async () => {
  const { calledWith, list, page } = await draw({
    accounts: [account("shop-app", "home"), account("shop-app", "work")],
    ready: { apps: [{ account: "home" }, { account: "work" }], ready: true },
  });
  assert.match(list()?.textContent ?? "", /Shop websiteFor refunds\.Sign in/u);
  await page.press("Sign in to Shop website: work at Shop");
  assert.deepEqual(calledWith("connect::accounts::web-sign-in"), [
    { app_account: "work", service: "shop" },
  ]);
});

test("a website of an account with several addresses asks for that alone", async () => {
  const { calledWith, page } = await draw({
    accounts: [account("shop-app", "home")],
    ready: {
      apps: [{ account: "home" }],
      homes: ["https://shop.example.com", "https://shop.example.org"],
      ready: true,
    },
  });
  await page.press("Sign in to Shop website: home at Shop");
  assert.doesNotMatch(dialogText(), /How to connect|Account in the app/u);
  await pick("Website", "https://shop.example.org");
  await pressInDialog("Sign in");
  assert.deepEqual(calledWith("connect::accounts::web-sign-in"), [
    {
      app_account: "home",
      origin: "https://shop.example.org",
      service: "shop",
    },
  ]);
});

test("a website no link ties to an account keeps a line of its own, whatever its name", async () => {
  const { list } = await draw({
    accounts: [
      account("shop-app", "home"),
      account("shop", "home"),
      { ...account("shop", "old"), app_account: "gone" },
    ],
    ready: { apps: [{ account: "home", website: "x" }], ready: true },
  });
  assert.equal(list()?.querySelectorAll("li li").length, 3);
});

test("a website connect ties to no account offers what still works: to remove it", async () => {
  const { calledWith, list, page } = await draw({
    accounts: [
      account("shop-app", "home"),
      account("shop", "old", "needs_sign_in"),
    ],
    ready: { apps: [{ account: "home" }], ready: true },
  });
  assert.match(
    list()?.textContent ?? "",
    /isn't tied to an account here.*Remove it, then sign in from the Shop account/u
  );
  assert.throws(() => page.button("Sign in again: old at Shop website"));
  // The list at the top offers no sign-in that connect would refuse.
  assert.match(
    page.container.textContent,
    /Shop website \(old\): it isn't tied to an account here/u
  );
  assert.throws(() => page.button("Sign in again: Shop website (old)"));
  await page.press("Remove: old at Shop website");
  assert.match(dialogText(), /Remove/u);
  assert.deepEqual(calledWith("connect::accounts::web-sign-in"), []);
});

test("a website tied to no account that ends soon is listed at the top without a sign-in", async () => {
  const at = new Date(Date.now() + 2 * 86_400_000).toISOString();
  const { page } = await draw({
    accounts: [
      account("shop-app", "home"),
      { ...account("shop", "old"), ends: { at, latest: false, soon: true } },
    ],
    ready: { apps: [{ account: "home" }], ready: true },
  });
  assert.match(
    page.container.textContent,
    /Shop website \(old\): it isn't tied to an account here/u
  );
  assert.throws(() => page.button("Sign in again: Shop website (old)"));
});

test("without an account of the app, a website that isn't tied to one says to sign in there first", async () => {
  const { list } = await draw({
    accounts: [account("shop", "old")],
    ready: { apps: [], ready: true },
  });
  assert.match(
    list()?.querySelector("li li")?.textContent ?? "",
    /^oldConnectedShop website.*sign in to Shop first, then to the website from that account/u
  );
});

test("an account that came through another way than the service's own says which", async () => {
  const { list } = await draw({ accounts: [account("shop-key", "home")] });
  assert.match(
    list()?.querySelector("li li")?.textContent ?? "",
    /^homeConnectedShop calendar feed/u
  );
});

test("a website that is called differently from its account says its own name", async () => {
  const { list } = await draw({
    accounts: [
      account("shop-app", "home"),
      { ...account("shop", "home-2"), app_account: "home", title: "Refunds" },
    ],
    ready: { apps: [{ account: "home", website: "home-2" }], ready: true },
  });
  assert.match(
    list()?.textContent ?? "",
    /Shop websiteConnectedRefundsFor refunds\./u
  );
});

test("a website being removed stays on its account's line", async () => {
  const pending = Promise.withResolvers<object>();
  const { list, page } = await draw({
    accounts: [
      account("shop-app", "home"),
      { ...account("shop", "home"), app_account: "home" },
    ],
    ready: { apps: [{ account: "home", website: "home" }], ready: true },
    removal: pending.promise,
  });
  await pressInMenu(page.press, "home at Shop website", "Remove");
  await pressInDialog("Remove");
  await vi.waitFor(() => {
    assert.match(list()?.textContent ?? "", /Shop websiteRemoving…/u);
  });
  const entries = [...(list()?.querySelectorAll("li li") ?? [])].filter(
    (line) => line.parentElement?.closest("li li") === null
  );
  assert.equal(entries.length, 1);
  await act(async () => {
    pending.resolve({ account: "home", service: "shop" });
    await pending.promise;
  });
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
