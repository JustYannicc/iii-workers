// @vitest-environment happy-dom
// A website that belongs to an app: connect names its accounts like the app's, so a name made from
// an email stands on an account that has no email of its own. On a stream or a shared screen it is
// covered all the same, in the rows, the dialogs and the form a website account is added in, and sent
// to connect as it is. Everywhere else the account goes by the email of the app's account.
import assert from "node:assert/strict";

import * as Schema from "effect/Schema";
import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import { webSignInFn } from "../../src/contracts.ts";
import type { Account, ServiceEntry } from "../../ui/src/suites.ts";
import {
  answers,
  keyAccount,
  service,
  withReadiness,
} from "../service-answers.ts";
import { mountConnections } from "./connections-page.ts";
import { choose, dialog, lineOf, pressIn } from "./flow-dom.ts";
import { broadcast, everything, onStream } from "./named-world.ts";

const DETAIL = /example[.-]com/u;
const ADA = "ada-example-com";
const BO = "bo-example-com";
const START = "connect::accounts::web-sign-in";
const OWN = "Use the sign-in from your own browser";

const APP: ServiceEntry = {
  ...service("shop-app", "Shop", "sign_in"),
  accounts: [ADA, BO],
};
const SITE: ServiceEntry = {
  ...service("shop", "Shop website", "web"),
  connecting: { part_of: "shop-app" },
};

const ofApp = (email: string, day: number): Account => {
  const {
    identity_unknown: _unknown,
    key_unchecked: _unchecked,
    ...account
  } = keyAccount("shop-app", email.replaceAll(/[@.]/gu, "-"));
  return {
    ...account,
    connected_at: `2026-03-0${day}T09:00:00Z`,
    default: day === 1,
    identity: { id: `u${day}`, name: email },
    proof: "proved",
  };
};

/** As connect keeps one: known by its own name alone (webIdentityOf). */
const website = (
  account: string,
  day: number,
  more: Partial<Account> = {}
): Account => {
  const {
    identity_unknown: _unknown,
    key_unchecked: _unchecked,
    ...row
  } = keyAccount("shop", account);
  return {
    ...row,
    // Signed in for the app's account it is named like, as connect's link says.
    app_account: account,
    connected_at: `2026-04-0${day}T09:00:00Z`,
    default: day === 1,
    identity: { id: `shop:${account}`, name: account },
    proof: "proved",
    ...more,
  };
};

interface Ended {
  readonly account?: string;
  readonly key?: string;
}

const showOpenly = async (
  websites: readonly Account[],
  free: readonly string[],
  /** How the sign-in that was started ended, well without a key; it goes on without. */
  ended?: Ended
) => {
  const reply = answers([]);
  const accounts = [
    ofApp("ada@example.com", 1),
    ofApp("bo@example.com", 2),
    ...websites,
  ];
  const client = fakeConsole(
    withReadiness((id, payload) => {
      switch (id) {
        case "connect::services::list": {
          return {
            services: [
              APP,
              { ...SITE, accounts: websites.map(({ account }) => account) },
            ],
          };
        }
        case "connect::accounts::list": {
          return { accounts };
        }
        case "connect::connections::list": {
          return { workers: [] };
        }
        case "connect::mcp-accounts::list":
        case "connect::steps::list": {
          return { services: [] };
        }
        case "connect::accounts::web-can-sign-in": {
          return {
            apps: free.map((account) => ({ account })),
            own_hosts: ["shop.test"],
            ready: true,
          };
        }
        case START: {
          // The account that signs in again, or the new one's.
          const { account: asked } = Schema.decodeUnknownSync(
            webSignInFn.input
          )(payload);
          return {
            account: asked ?? free[0] ?? ADA,
            attempt: "try-1",
            state: "signing_in",
            tab: "tab-1",
          };
        }
        case "connect::accounts::attempt": {
          if (ended === undefined) {
            return { service: "shop", state: "waiting" };
          }
          return ended.key === undefined
            ? { account: ended.account, service: "shop", state: "done" }
            : {
                ...(ended.account !== undefined && { account: ended.account }),
                reason: { key: ended.key, text: "planted-words" },
                service: "shop",
                state: "failed",
              };
        }
        default: {
          return reply(id, payload);
        }
      }
    })
  );
  const page = await mountConnections(client, { panels: true });
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    page.button("Add account for Shop");
    assert.ok(
      client.calls.some(
        ({ functionId }) =>
          functionId === "connect::accounts::sign-in-readiness"
      )
    );
  });
  return {
    ...page,
    starts: () =>
      client.calls.flatMap(({ functionId, payload }) =>
        functionId === START ? [payload] : []
      ),
  };
};

/** The page as somebody opens it who is on a stream already. */
const show = async (
  websites: readonly Account[],
  free: readonly string[],
  ended?: Ended
) => {
  await broadcast();
  return await showOpenly(websites, free, ended);
};

/** The line of the website's account: the app's can be called the same. */
const siteLine = (container: HTMLElement, name: string) => {
  const line = [...container.querySelectorAll("section li li")].find(
    (each) =>
      each.textContent.startsWith(name) &&
      each.textContent.includes("Shop website")
  );
  assert.ok(line, name);
  return line;
};

const pick = async (
  label: string,
  option: string,
  /** While its options are open. */
  onOpen?: () => void
) => {
  const trigger = dialog().querySelector<HTMLElement>(
    `[role="combobox"][aria-label="${label}"]`
  );
  assert.ok(trigger, label);
  await act(async () => {
    trigger.click();
    await Promise.resolve();
  });
  onOpen?.();
  const found = [
    ...document.querySelectorAll<HTMLElement>('[role="option"]'),
  ].find(({ textContent }) => textContent.startsWith(option));
  assert.ok(found, option);
  await act(async () => {
    found.click();
    await Promise.resolve();
  });
};

test.each([
  ["nobody named", {}],
  ["with its name as what it is called", { display_name: ADA }],
  ["named by whoever started it", { display_name: ADA, named: true }],
] satisfies [string, Partial<Account>][])(
  "a website's only account, %s, goes by Account",
  async (_which, more) => {
    const { container, press } = await show([website(ADA, 1, more)], []);
    siteLine(container, "Account");
    assert.doesNotMatch(everything(), DETAIL);
    await press("More for Account at Shop website");
    const rename = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ].find(({ textContent }) => textContent === "Rename");
    assert.ok(rename);
    await act(async () => {
      rename.click();
      await Promise.resolve();
    });
    assert.match(dialog().textContent, /under its fixed name/u);
    assert.doesNotMatch(everything(), DETAIL);
  }
);

test("two of them are told apart by number, one numbered after its app's account among them", async () => {
  const { container } = await show(
    [
      website(ADA, 1, { display_name: ADA }),
      website(`${BO}-2`, 2, { display_name: `${BO}-2` }),
    ],
    []
  );
  siteLine(container, "Account 1");
  const second = siteLine(container, "Account 2");
  assert.match(second.textContent, /Approvals may call it/u);
  assert.doesNotMatch(everything(), DETAIL);
  await pressIn(second, "name of Account 2 hidden in broadcast mode");
  assert.doesNotMatch(everything(), DETAIL);
});

test("while one is being removed the open sign-in of the other keeps its number", async () => {
  const { container } = await show(
    [
      website(ADA, 1, { removing: true }),
      website(BO, 2, {
        signing_in: { id: "open-1", tab: "tab-1" },
        status: "needs_sign_in",
      }),
    ],
    []
  );
  assert.deepEqual(
    [...container.querySelectorAll('button[aria-label^="Cancel"]')].map(
      (each) => each.getAttribute("aria-label")
    ),
    ["Cancel the Account 2 at Shop website sign-in"]
  );
});

test.each([
  ["Account", "connect names no account", {}],
  ["Account", "connect names it by its own name", { account: ADA }],
  ["Account 2", "connect names no account", {}],
  ["Account 2", "connect names it by its own name", { account: BO }],
])(
  "a sign-in of %s that failed goes by the row's name, %s",
  async (tag, _which, said) => {
    const { container } = await show(
      [
        website(ADA, 1, {
          display_name: "Shop website",
          status: "needs_sign_in",
        }),
        website(BO, 2, {
          display_name: "Shop website 2",
          status: "needs_sign_in",
        }),
      ],
      [],
      { ...said, key: "sign-in.expired" }
    );
    const again = container.querySelector<HTMLElement>(
      `button[aria-label^="Sign in again"][aria-label$=" ${tag} at Shop website"]`
    );
    assert.ok(again);
    await act(async () => {
      again.click();
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      assert.ok(document.body.textContent.includes(`${tag} · `));
    });
    assert.doesNotMatch(everything(), DETAIL);
  }
);

test("a sign-in that worked goes by the row's name too", async () => {
  const { container, said } = await show(
    [
      website(ADA, 1, { display_name: "Shop website" }),
      website(BO, 2, {
        display_name: "Shop website 2",
        status: "needs_sign_in",
      }),
    ],
    [],
    { account: BO }
  );
  const again = container.querySelector<HTMLElement>(
    'button[aria-label^="Sign in again"][aria-label$=" Account 2 at Shop website"]'
  );
  assert.ok(again);
  await act(async () => {
    again.click();
    await Promise.resolve();
  });
  await vi.waitFor(() => {
    assert.ok(
      [...said.values()].includes("Shop website: Account 2 is connected.")
    );
  });
  assert.doesNotMatch([...said.values()].join(" "), DETAIL);
  assert.doesNotMatch(everything(), DETAIL);
});

test("the app's own accounts keep their names beside them", async () => {
  const { container } = await show([website(ADA, 1)], []);
  lineOf(container, "Account 2");
  await choose(container, "Account 2", "Rename");
  assert.doesNotMatch(everything(), DETAIL);
});

test("the form for a website account writes no name of the app's into the page, and sends the one picked", async () => {
  const { press, starts } = await show([], [ADA, BO]);
  await press("Add account for Shop");
  await pick("How to connect", "Shop website");
  assert.match(dialog().textContent, /Account in the app/u);
  assert.doesNotMatch(everything(), DETAIL);
  await pick("Account in the app", "Account 2", () => {
    assert.doesNotMatch(everything(), DETAIL);
  });
  assert.doesNotMatch(everything(), DETAIL);
  await pressIn(dialog(), "Sign in");
  await vi.waitFor(() => {
    assert.deepEqual(starts(), [{ app_account: BO, service: "shop" }]);
  });
  assert.doesNotMatch(everything(), DETAIL);
});

test("the first of the app's accounts is sent when nothing else is picked", async () => {
  const { press, starts } = await show([], [ADA, BO]);
  await press("Add account for Shop");
  await pick("How to connect", "Shop website");
  await pressIn(dialog(), "Sign in");
  await vi.waitFor(() => {
    assert.deepEqual(starts(), [{ app_account: ADA, service: "shop" }]);
  });
});

test("on its app's account, the sign-in of the person's own browser is offered where the website needs one", async () => {
  const { container } = await show(
    [website(ADA, 1, { status: "needs_sign_in" }), website(BO, 2)],
    []
  );
  const offers = [...container.querySelectorAll("button")].filter(
    ({ textContent }) => textContent === OWN
  );
  assert.equal(offers.length, 1, "not where it works, nor for the app itself");
  const line = offers[0]?.closest("li");
  assert.match(line?.textContent ?? "", /^Shop website/u);
  assert.doesNotMatch(everything(), DETAIL);
  await act(async () => {
    offers[0]?.click();
    await Promise.resolve();
  });
  assert.match(dialog().textContent, /Copied as cURL/u);
  assert.doesNotMatch(everything(), DETAIL);
});

test("on a console of one's own a website's account goes by the email of its app's account", async () => {
  const { container, press } = await showOpenly(
    [website(ADA, 1), website("main-2", 2, { app_account: BO })],
    []
  );
  // On the line of that account, which says the email already.
  assert.doesNotMatch(siteLine(container, "Shop website").textContent, /@/u);
  assert.doesNotMatch(document.body.textContent, /Account \d/u);
  await press("More for bo@example.com at Shop website");
  const removes = [
    ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
  ].find(({ textContent }) => textContent === "Remove");
  assert.ok(removes);
  await act(async () => {
    removes.click();
    await Promise.resolve();
  });
  assert.match(dialog().textContent, /Remove bo@example\.com\?/u);
});

test("there the form for a website account names the app's accounts by their emails", async () => {
  const { press, starts } = await showOpenly([], [ADA, BO]);
  await press("Add account for Shop");
  await pick("How to connect", "Shop website");
  await pick("Account in the app", "bo@example.com");
  await pressIn(dialog(), "Sign in");
  await vi.waitFor(() => {
    assert.deepEqual(starts(), [{ app_account: BO, service: "shop" }]);
  });
});

/** How often the page says of an account why something failed. */
const says = (name: string) =>
  document.body.textContent.split(`${name} · `).length - 1;

test("why a sign-in failed names the account anew when the console goes on a stream, and back", async () => {
  const { container } = await showOpenly(
    [
      website(ADA, 1, { status: "needs_sign_in" }),
      website(BO, 2, { status: "needs_sign_in" }),
    ],
    [],
    { account: BO, key: "sign-in.expired" }
  );
  const again = container.querySelector<HTMLElement>(
    'button[aria-label="Sign in again: bo@example.com at Shop website"]'
  );
  assert.ok(again);
  await act(async () => {
    again.click();
    await Promise.resolve();
  });
  await vi.waitFor(() => {
    assert.equal(says("bo@example.com"), 1);
  });
  await broadcast();
  assert.deepEqual([says("Account 2"), says("bo@example.com")], [1, 0]);
  assert.doesNotMatch(everything(), DETAIL);
  await onStream(false);
  assert.deepEqual([says("Account 2"), says("bo@example.com")], [0, 1]);
});
