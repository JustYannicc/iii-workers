// @vitest-environment happy-dom
// An MCP server's card on the Connections page, rendered with React in a DOM: Connect opening the
// sign-in in a tab opened in the click with nothing asked first, each account by its title and
// state, actions only for one added here, Rename, why accounts can't be connected in plain words,
// and Remove asked once. It calls connect's own functions only, and says refusals in the page's
// own words.
import assert from "node:assert/strict";

import * as Effect from "effect/Effect";
import { constVoid } from "effect/Function";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Schema from "effect/Schema";
import { ConsolePage, useAtomValue } from "iii-effect-ui/react";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test, vi } from "vitest";

import {
  listSiteIcons,
  McpAccountRefused,
  mcpAccountsAdd,
  mcpAccountsList,
  McpAccountState,
  McpAccountWhy,
  McpRemovalStep,
  stepsWorkersChanged,
} from "../../src/contracts.ts";
import { sample } from "../../ui/fixtures/sample.ts";
import { GENERIC } from "../../ui/src/failure-words.ts";
import type { Confirm, OpenTab } from "../../ui/src/mcp-account-actions.ts";
import { McpAccountsCard } from "../../ui/src/mcp-accounts-view.tsx";
import {
  accountLook,
  accountWords,
  manualRefusal,
  refusalWords,
} from "../../ui/src/mcp-accounts.ts";
import type { McpRow } from "../../ui/src/mcp-accounts.ts";
import { catalogue } from "../../ui/src/service-list.ts";
import { Services } from "../../ui/src/services.tsx";
import type { Opener, SignInTab } from "../../ui/src/sign-in-tab.ts";
import {
  connectMcpAccount,
  mcpAccountRows,
  shown,
  signOutMcpAccount,
} from "../../ui/src/state.ts";
import { service } from "../service-answers.ts";

declare global {
  // React's switch for act() outside a test library.
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const ROW: McpRow = {
  accounts: [
    { by: "hand", label: "lab", server: "cloudflare-lab", state: "connected" },
    {
      by: "conflict",
      label: "ops",
      server: "cloudflare-ops",
      state: "sign_in_again",
    },
    {
      by: "connect",
      label: "work",
      server: "cloudflare-work",
      state: "connected",
    },
  ],
  guard: "ready",
  guard_glob: "mcp::cloudflare-*::*",
  mcp_client: "ready",
  service: "cloudflare",
};

const ATTEMPT = "0b5f5c1e-3a52-4d0e-8a63-3f6f5f0c9a11";

const SERVICE = { id: "cloudflare", logo: "cloudflare", name: "Cloudflare" };

/** A tab as the browser opens it, recording where it was sent. */
const tabStandIn = () => {
  const sent: string[] = [];
  let closed = false;
  let navigationFails = false;
  const tab: SignInTab = {
    close: () => {
      closed = true;
    },
    get closed() {
      return closed;
    },
    location: {
      replace: (url) => {
        if (navigationFails) {
          throw new Error("Navigation failed");
        }
        sent.push(url);
      },
    },
    opener: "the console",
  };
  let blocked = false;
  let opened = 0;
  const opener: Opener = {
    host: "console.example.com",
    open: () => {
      opened += 1;
      return blocked ? null : tab;
    },
  };
  return {
    block: () => {
      blocked = true;
    },
    failNavigation: () => {
      navigationFails = true;
    },
    isClosed: () => closed,
    /** How many tabs a click opened. */
    opened: () => opened,
    opener,
    sent,
    tab,
  };
};

/** Waits, inside act, until `check` holds: the card's state settles as its calls answer. */
const settled = async (check: () => void | Promise<void>) => {
  await vi.waitFor(async () => {
    // Each look first lets React apply what answered meanwhile.
    await act(async () => {
      await Promise.resolve();
    });
    await check();
  });
};

/** How the stand-in console answers a call, as fakeConsole takes it. */
type Answer = Parameters<typeof fakeConsole>[0];

const ListedServices = (props: { confirm: Confirm; openTab: OpenTab }) => {
  const { data } = useAtomValue(shown);
  const accounts = useAtomValue(mcpAccountRows);
  if (data === null) {
    return null;
  }
  const { rows } = catalogue(
    data,
    [],
    [],
    undefined,
    undefined,
    AsyncResult.isSuccess(accounts) ? accounts.value.services : []
  );
  return createElement(Services, {
    rows,
    services: data.services,
    onStart: constVoid,
    render: (suite) =>
      createElement(
        "p",
        {
          key: suite.id,
          "data-suite": suite.id,
          "data-client": suite.importHere?.clientId,
        },
        suite.accounts.map(({ account }) => account).join(", ")
      ),
    renderStep: () => null,
    renderMcp: (entry, onStart) =>
      createElement(McpAccountsCard, {
        ...props,
        onStart,
        key: entry.id,
        service: entry,
        row: entry.row,
      }),
  });
};

const draw = (
  row: McpRow | "listed" | undefined,
  answer: Answer,
  notYet?: string,
  taken: readonly string[] = [],
  serviceId = SERVICE.id
) => {
  const client = fakeConsole(answer);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const unmount = () => {
    act(() => {
      root.unmount();
    });
    container.remove();
  };
  onTestFinished(() => {
    if (container.isConnected) {
      unmount();
    }
  });
  const asked: string[] = [];
  let yes = false;
  const tab = tabStandIn();
  const confirm: Confirm = async ({ title }) => {
    asked.push(title);
    return await Promise.resolve(yes);
  };
  const openTab = () => tab.opener;
  act(() => {
    root.render(
      createElement(ConsolePage, {
        children:
          row === "listed"
            ? createElement(ListedServices, { confirm, openTab })
            : createElement(McpAccountsCard, {
                confirm,
                openTab,
                row,
                service: { ...SERVICE, id: serviceId, notYet, taken },
              }),
        host: client,
      })
    );
  });
  // An outgoing tab can still contain buttons for the same account.
  const selected = () => {
    if (row !== "listed") {
      return container;
    }
    const id = container
      .querySelector('[role="tab"][aria-selected="true"]')
      ?.getAttribute("aria-controls");
    const panel = container.querySelector(`[id="${id}"]`);
    assert.ok(panel);
    return panel;
  };
  const button = (name: string) => {
    const found = [...selected().querySelectorAll("button")].find(
      (each) => (each.getAttribute("aria-label") ?? each.textContent) === name
    );
    assert.ok(found, `no button ${name}`);
    return found;
  };
  const press = (name: string) => {
    act(() => {
      button(name).click();
    });
  };
  /** An account's menu, opened if it is not: its item by name. */
  const menuItem = async (account: string, name: string) => {
    if (document.querySelector('[role="menu"]') === null) {
      await act(async () => {
        button(`More for ${account}`).click();
        await Promise.resolve();
      });
    }
    const item = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ].find((each) => each.textContent === name);
    assert.ok(item, `no ${name} in the menu of ${account}`);
    return item;
  };
  const choose = async (account: string, name: string) => {
    const item = await menuItem(account, name);
    await act(async () => {
      item.click();
      await Promise.resolve();
    });
  };
  const isOff = async (account: string, name: string) => {
    const item = await menuItem(account, name);
    return item.getAttribute("aria-disabled") === "true";
  };
  /** Whether a button is offered at all. */
  const offers = (name: string) =>
    [...selected().querySelectorAll("button")].some(
      (each) => (each.getAttribute("aria-label") ?? each.textContent) === name
    );
  const rename = async (account: string, to: string) => {
    press(`Rename ${account}`);
    const field = document.querySelector<HTMLInputElement>("form input");
    assert.ok(field);
    const native:
      | { readonly set?: (this: HTMLInputElement, next: string) => void }
      | undefined = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    );
    assert.ok(native?.set, "the DOM has an input value setter");
    const { set } = native;
    await act(async () => {
      set.call(field, to);
      field.dispatchEvent(new Event("input", { bubbles: true }));
      await Promise.resolve();
    });
    await act(async () => {
      field.form?.requestSubmit();
      await Promise.resolve();
    });
  };
  const select = (name: string) => {
    const trigger = [
      ...container.querySelectorAll<HTMLElement>('[role="tab"]'),
    ].find((item) => item.textContent.startsWith(name));
    assert.ok(trigger);
    act(() => {
      trigger.click();
    });
  };
  return {
    answerYes: (to: boolean) => {
      yes = to;
    },
    asked,
    button,
    /** What the page asked of connect, but for the icons every logo reads. */
    get calls() {
      return client.calls.filter(
        ({ functionId }) => functionId !== listSiteIcons.id
      );
    },
    /** The button that adds an account: the first one's, or another's. */
    addName: () =>
      offers("Connect Cloudflare")
        ? "Connect Cloudflare"
        : "Add another Cloudflare account",
    choose,
    client,
    container,
    isOff,
    offers,
    rename,
    press,
    register: async () => {
      await act(async () => {
        await client.fire("connect::services::register");
      });
    },
    select,
    selected,
    tab,
    unmount,
  };
};

const refusing =
  (refusal: Pick<McpAccountRefused, "_tag" | "code" | "step">): Answer =>
  (id) => {
    throw typedFailure(id, refusal);
  };

/** No account yet: the row a person first sees. */
const EMPTY: McpRow = { ...ROW, accounts: [] };
/** The one account Connect made, which nobody named. */
const own = (
  state: McpRow["accounts"][number]["state"],
  label = "main"
): McpRow["accounts"][number] => ({
  by: "connect",
  label,
  server: `cloudflare-${label}`,
  state,
});

/** What no row says to a person: how it works behind the page. */
const INNER =
  /mcp-client|MCP client|agent-guard|guard|deny|::|\*|\bentry\b|template|operator|\bmain\b/iu;

test("each account says its state; only one added here offers Rename, Sign in again, Sign out and Remove", async () => {
  const page = draw(ROW, () => ({}));
  const text = page.container.textContent;
  assert.match(text, /Cloudflare/u);
  assert.match(text, /labConnected.*Set up outside this page/u);
  assert.match(text, /opsNeeds attention.*uses this account's name/u);
  assert.match(text, /workConnected/u);
  assert.doesNotMatch(text, INNER);
  const labels = [...page.container.querySelectorAll("button")].map(
    (each) => each.getAttribute("aria-label") ?? each.textContent
  );
  assert.deepEqual(labels, [
    "Rename work at Cloudflare",
    "More for work at Cloudflare",
    "Add another Cloudflare account",
  ]);
  assert.equal(await page.isOff("work at Cloudflare", "Sign in again"), false);
  assert.equal(await page.isOff("work at Cloudflare", "Sign out"), false);
  assert.equal(await page.isOff("work at Cloudflare", "Remove…"), false);
  assert.equal(page.container.querySelector("form, input"), null);
});

test("an account never says it was checked: nothing here asks its server", () => {
  const { container } = draw(ROW, () => ({}));
  assert.doesNotMatch(container.textContent, /Check(?:ed| now)/u);
});

test("an account that needs removal offers only Remove until it is connected again", () => {
  const page = draw(
    { ...ROW, accounts: [own("remove_and_add", "work")] },
    () => ({})
  );
  assert.match(
    page.container.textContent,
    /Needs attention.*Remove this account, then connect it again/u
  );
  assert.equal(page.offers("Sign in again to work at Cloudflare"), false);
  assert.equal(page.offers("More for work at Cloudflare"), false);
  assert.equal(page.button("Remove work at Cloudflare").disabled, false);
});

test("Connect asks for no name and opens the sign-in in the tab opened in the click", async () => {
  const answer = Promise.withResolvers<{
    attempt: string;
    authorize_url: string;
    label: string;
  }>();
  const page = draw(EMPTY, async (id) =>
    id === "connect::mcp-accounts::add" ? await answer.promise : {}
  );
  assert.equal(page.container.querySelector("form, input"), null);
  assert.match(
    page.container.textContent,
    /Not connected.*No account connected yet\. Connect one so iii can use it\.Connect Cloudflare/u
  );
  assert.equal(page.tab.opened(), 0);
  page.press("Connect Cloudflare");
  // Before connect has answered: the tab is the click's own.
  assert.equal(page.tab.opened(), 1);
  assert.deepEqual(page.tab.sent, []);
  await act(async () => {
    answer.resolve({
      attempt: ATTEMPT,
      authorize_url: "https://mcp.example.com/authorize?server=cloudflare-main",
      label: "main",
    });
    await answer.promise;
  });
  await settled(() => {
    assert.deepEqual(page.tab.sent, [
      "https://mcp.example.com/authorize?server=cloudflare-main",
    ]);
  });
  assert.deepEqual(started(page.calls), [
    {
      functionId: "connect::mcp-accounts::add",
      payload: { label: "main", service: "cloudflare" },
    },
  ]);
  assert.equal(page.tab.tab.opener, null);
});

test("another account gets the next free label, past one set up outside this page", async () => {
  const page = draw(
    { ...ROW, accounts: [own("connected"), own("connected", "main-2")] },
    () => ({ attempt: ATTEMPT, authorize_url: authorize, label: "main-4" }),
    undefined,
    ["main-3"]
  );
  assert.equal(page.offers("Connect Cloudflare"), false);
  page.press("Add another Cloudflare account");
  await settled(() => {
    assert.deepEqual(page.tab.sent, [authorize]);
  });
  assert.deepEqual(started(page.calls)[0]?.payload, {
    label: "main-4",
    service: "cloudflare",
  });
});

test.each(["set_up_by_hand", "label_taken"] as const)(
  "Connect goes on to the next free label when one the list leaves out is %s",
  async (code) => {
    const page = draw(EMPTY, (id, payload) => {
      if (id !== "connect::mcp-accounts::add") {
        return {};
      }
      const { label } = Schema.decodeUnknownSync(mcpAccountsAdd.input)(payload);
      if (label !== "main-3") {
        throw typedFailure(id, { _tag: "McpAccountRefused", code });
      }
      return { attempt: ATTEMPT, authorize_url: authorize, label };
    });
    page.press("Connect Cloudflare");
    await settled(() => {
      assert.deepEqual(page.tab.sent, [authorize]);
    });
    assert.equal(page.tab.opened(), 1);
    assert.deepEqual(
      started(page.calls).map(({ payload }) => payload),
      ["main", "main-2", "main-3"].map((label) => ({
        label,
        service: "cloudflare",
      }))
    );
    assert.equal(page.container.querySelector('[role="alert"]'), null);
  }
);

test("Connect tries no other label after any other refusal, and stops in the end", async () => {
  const other = draw(
    EMPTY,
    refusing({ _tag: "McpAccountRefused", code: "changed" })
  );
  other.press("Connect Cloudflare");
  await alertOf(other);
  assert.equal(started(other.calls).length, 1);
  const always = draw(
    EMPTY,
    refusing({ _tag: "McpAccountRefused", code: "label_taken" })
  );
  always.press("Connect Cloudflare");
  assert.equal(
    await alertOf(always),
    "The account couldn't be added just now. Reload the page and try again."
  );
  assert.equal(started(always.calls).length, 8);
  assert.ok(always.tab.isClosed());
});

test("a service whose name leaves no room for a label offers no Connect", () => {
  const page = draw(EMPTY, () => ({}), undefined, [], "a".repeat(20));
  assert.equal(page.container.querySelector("button"), null);
});

test("accounts nobody named are the service's name, numbered from the second on", () => {
  const page = draw(
    {
      ...ROW,
      accounts: [
        own("connected"),
        own("sign_in_again", "main-2"),
        own("connected", "work"),
        { ...own("connected", "home"), title: "Family" },
      ],
    },
    () => ({})
  );
  const titles = [...page.container.querySelectorAll("li")].map(
    (item) => item.querySelector("span > span")?.textContent
  );
  assert.deepEqual(titles, ["Cloudflare", "Cloudflare 2", "work", "Family"]);
  assert.doesNotMatch(page.container.textContent, INNER);
  page.button("Sign in again to Cloudflare 2");
});

test("Rename sends the account's label and the name typed, and refuses one another account shows", async () => {
  const accounts = [own("connected"), own("connected", "work")];
  const page = draw({ ...ROW, accounts }, () => ({ renamed: true }));
  await page.rename("Cloudflare", " work ");
  assert.match(
    document.body.textContent,
    /Cloudflare has an account called work already\./u
  );
  assert.deepEqual(page.calls, []);
  await page.rename("Cloudflare", "Cloudflare 3");
  assert.match(
    document.body.textContent,
    /The page itself uses names like Cloudflare 3\. Pick another\./u
  );
  assert.deepEqual(page.calls, []);
  await page.rename("Cloudflare", " Office ");
  await settled(() => {
    assert.match(
      page.container.textContent,
      /The account is now called Office\./u
    );
  });
  assert.deepEqual(page.calls, [
    {
      functionId: "connect::mcp-accounts::rename",
      payload: { label: "main", service: "cloudflare", title: "Office" },
    },
  ]);
});

/** What a click asked for: the reads of how its sign-in stands come after. */
const started = (calls: ReturnType<typeof draw>["calls"]) =>
  calls.filter(({ functionId }) => functionId !== "connect::accounts::attempt");

/** The alert the card shows, once it does. */
const alertOf = async (page: ReturnType<typeof draw>) => {
  await settled(() => {
    assert.ok(page.container.querySelector('[role="alert"]'));
  });
  return page.container.querySelector('[role="alert"]')?.textContent ?? "";
};

test("a refusal is said in the page's words and its tab is closed", async () => {
  const page = draw(
    ROW,
    refusing({ _tag: "McpAccountRefused", code: "set_up_by_hand" })
  );
  page.press("Add another Cloudflare account");
  assert.equal(
    await alertOf(page),
    "Something set up outside this page uses this account's name, so it's left alone."
  );
  assert.ok(page.tab.isClosed());
});

test("NOT_OWNER on mcp-client's side reads as something to try again", async () => {
  const page = draw(
    ROW,
    refusing({ _tag: "McpAccountRefused", code: "not_managing" })
  );
  page.press("Add another Cloudflare account");
  assert.equal(
    await alertOf(page),
    "This can't be changed here yet. Try again in a moment."
  );
});

const reason = "Waiting for setup.";
const authorize = "https://mcp.example.com/authorize";
const blockedStart = (id: string) =>
  typedFailure(id, {
    _tag: "SignInFailed",
    kind: "not_set_up",
    reason: "Raw failure",
    said: { id: "connecting.not-yet", args: { waiting: "raw-argument" } },
  });

const managedPage = async (
  tab: string,
  unavailable: () => boolean,
  start: Answer
) => {
  // Available holds no account; Needs attention holds one whose sign-in ended.
  const accounts = {
    All: ROW.accounts,
    Available: [],
    "Needs attention": [
      ...ROW.accounts.slice(0, 2),
      own("sign_in_again", "work"),
    ],
  }[tab];
  const listed = service("cloudflare", "Cloudflare", "mcp_client");
  const page = draw("listed", (id, input) => {
    if (id === "connect::services::list") {
      return {
        services: [
          unavailable()
            ? { ...listed, connecting: { not_yet: reason } }
            : listed,
        ],
      };
    }
    if (id === "connect::mcp-accounts::list") {
      return {
        services: [{ ...ROW, accounts }],
      };
    }
    if (
      id === "connect::mcp-accounts::add" ||
      id === "connect::mcp-accounts::sign-in-again"
    ) {
      return start(id, input);
    }
    return id === "connect::clients::list" ? { clients: [] } : { accounts: [] };
  });
  await settled(() => {
    assert.equal(page.button(page.addName()).disabled, false);
  });
  if (tab !== "All") {
    page.select(tab);
  }
  return page;
};

const WORK = "work at Cloudflare";
const AGAIN = `Sign in again to ${WORK}`;

const tryStart = async (page: ReturnType<typeof draw>, action: string) => {
  if (action === "add") {
    page.press(page.addName());
  } else if (page.offers(AGAIN)) {
    page.press(AGAIN);
  } else {
    await page.choose(WORK, "Sign in again");
  }
};

const checkServiceLeftWithoutAlert = async (page: ReturnType<typeof draw>) => {
  await page.register();
  await settled(() => {
    assert.match(
      page.selected().textContent,
      /Nothing available|Nothing needs you/u
    );
  });
  assert.equal(
    page.container.querySelector('[role="alert"]')?.textContent,
    undefined
  );
};

test.each([
  ["add", "Available"],
  ["sign-in-again", "Needs attention"],
])(
  "a blocked popup for %s shows only the tab error before the service leaves %s",
  async (action, tab) => {
    let unavailable = false;
    const page = await managedPage(
      tab,
      () => unavailable,
      () => assert.fail("A blocked popup must not start sign-in")
    );
    page.tab.block();
    await tryStart(page, action);
    assert.equal(
      await alertOf(page),
      "The browser did not open a new tab. Allow this console to open tabs and try again."
    );
    assert.deepEqual(page.tab.sent, []);
    assert.equal(
      page.calls.some(
        ({ functionId }) =>
          functionId === "connect::mcp-accounts::add" ||
          functionId === "connect::mcp-accounts::sign-in-again"
      ),
      false
    );
    unavailable = true;
    await checkServiceLeftWithoutAlert(page);
  }
);

test.each([
  ["add", "Available"],
  ["sign-in-again", "Needs attention"],
])(
  "a successful %s shows no alert when the service later leaves %s",
  async (action, tab) => {
    let unavailable = false;
    const page = await managedPage(
      tab,
      () => unavailable,
      (id) => {
        assert.equal(id, `connect::mcp-accounts::${action}`);
        return { attempt: ATTEMPT, authorize_url: authorize, label: "home" };
      }
    );
    await tryStart(page, action);
    await settled(() => {
      assert.deepEqual(page.tab.sent, [authorize]);
      assert.equal(page.button(page.addName()).disabled, false);
    });
    unavailable = true;
    await checkServiceLeftWithoutAlert(page);
  }
);

test.each([
  [
    "add",
    "Available",
    "label taken",
    "The account couldn't be added just now. Reload the page and try again.",
  ],
  ["sign-in-again", "Needs attention", "unknown refusal", GENERIC],
  [
    "add",
    "Available",
    "invalid link",
    "The sign-in link is broken, so it can't be opened. Try again; if it stays like this, the server's public address is wrong.",
  ],
  [
    "sign-in-again",
    "Needs attention",
    "closed tab",
    "The sign-in tab was closed before it opened.",
  ],
  ["add", "Available", "navigation error", GENERIC],
])(
  "a failed %s on %s reports only the original problem (%s) after opening a tab",
  async (action, tab, problem, expected) => {
    let unavailable = false;
    const page = await managedPage(
      tab,
      () => unavailable,
      (id) => {
        if (problem === "label taken") {
          throw typedFailure(id, {
            _tag: "McpAccountRefused",
            code: "label_taken",
          });
        }
        if (problem === "unknown refusal") {
          throw typedFailure(id, {
            _tag: "SignInFailed",
            kind: "not_set_up",
            reason: "Raw failure",
            said: { id: "connecting.unknown", args: {} },
          });
        }
        if (problem === "closed tab") {
          page.tab.tab.close();
        }
        return {
          attempt: ATTEMPT,
          authorize_url: problem === "invalid link" ? "invalid" : authorize,
          label: "home",
        };
      }
    );
    if (problem === "navigation error") {
      page.tab.failNavigation();
    }
    await tryStart(page, action);
    assert.equal(await alertOf(page), expected);
    assert.ok(
      page.calls.some(
        ({ functionId }) => functionId === `connect::mcp-accounts::${action}`
      )
    );
    assert.equal(page.tab.tab.opener, null);
    assert.ok(page.tab.isClosed());
    assert.deepEqual(page.tab.sent, []);
    unavailable = true;
    await checkServiceLeftWithoutAlert(page);
  }
);

test.each(["success", "invalid link"])(
  "a late Add result (%s) cannot clear a newer sign-in attempt for the same service",
  async (result) => {
    const add = Promise.withResolvers<{
      attempt: string;
      authorize_url: string;
      label: string;
    }>();
    const again = Promise.withResolvers<never>();
    const signIn = "connect::mcp-accounts::sign-in-again";
    let blocked = false;
    const page = await managedPage(
      "Needs attention",
      () => blocked,
      async (id) => await (id === signIn ? again.promise : add.promise)
    );
    page.select("All");
    await tryStart(page, "add");
    page.select("Needs attention");
    page.press(AGAIN);
    await settled(() => {
      assert.ok(page.calls.some(({ functionId }) => functionId === signIn));
    });
    add.resolve({
      attempt: ATTEMPT,
      authorize_url: result === "success" ? authorize : "invalid",
      label: "home",
    });
    await settled(() => {
      if (result === "success") {
        assert.deepEqual(page.tab.sent, [authorize]);
      } else {
        assert.ok(page.tab.isClosed());
      }
    });
    blocked = true;
    again.reject(blockedStart(signIn));
    assert.equal(await alertOf(page), `Cloudflare · ${reason}`);
  }
);

test.each([
  ["add", "All"],
  ["sign-in-again", "All"],
  ["add", "Available"],
  ["sign-in-again", "Needs attention"],
])(
  "a stale %s shows the new service explanation on %s without displaying the failure",
  async (action, tab) => {
    let blocked = false;
    const page = await managedPage(
      tab,
      () => blocked,
      (id) => {
        assert.equal(id, `connect::mcp-accounts::${action}`);
        blocked = true;
        throw blockedStart(id);
      }
    );
    await tryStart(page, action);
    if (tab === "All") {
      assert.equal(
        await alertOf(page),
        "This service cannot be connected yet."
      );
    } else {
      await settled(() => {
        assert.equal(
          page.container.querySelector('[role="tab"][aria-selected="true"]')
            ?.textContent,
          tab
        );
        assert.equal(
          page.container.querySelector('[role="alert"]')?.textContent,
          `Cloudflare · ${reason}`
        );
      });
      page.select("All");
      assert.equal(page.container.querySelector('[role="alert"]'), null);
    }
    assert.ok(page.tab.isClosed());
    await settled(() => {
      assert.ok(page.container.textContent.includes(reason));
    });
    assert.doesNotMatch(
      page.container.textContent,
      /Raw failure|raw-argument/u
    );
    assert.equal(page.container.querySelector("form"), null);
    if (tab === "Available") {
      return;
    }
    if (page.offers(AGAIN)) {
      assert.equal(page.button(AGAIN).disabled, true);
    } else {
      assert.equal(await page.isOff(WORK, "Sign in again"), true);
    }
    assert.equal(await page.isOff(WORK, "Sign out"), false);
    assert.equal(await page.isOff(WORK, "Remove…"), false);
  }
);

test("an unfamiliar sign-in refusal stays generic", async () => {
  const page = draw(ROW, (id) => {
    throw typedFailure(id, {
      _tag: "SignInFailed",
      kind: "not_set_up",
      reason: "Raw failure",
      said: { id: "connecting.unknown", args: {} },
    });
  });
  await page.choose(WORK, "Sign in again");
  assert.equal(await alertOf(page), GENERIC);
  assert.ok(page.tab.isClosed());
});

/** Signing in is off, and signing out and removing are not. */
const onlyCleanup = async (page: ReturnType<typeof draw>) => {
  assert.equal(await page.isOff(WORK, "Sign in again"), true);
  assert.equal(await page.isOff(WORK, "Sign out"), false);
  assert.equal(await page.isOff(WORK, "Remove…"), false);
};

test("a waiting service shows its reason instead of Connect and keeps cleanup available", async () => {
  const page = draw(ROW, () => ({}), "Waiting for setup.");
  assert.match(page.container.textContent, /Waiting for setup\./u);
  assert.equal(page.offers("Connect Cloudflare"), false);
  assert.equal(page.offers("Add another Cloudflare account"), false);
  await onlyCleanup(page);
  const first = draw(EMPTY, () => ({}), "Waiting for setup.");
  assert.match(
    first.container.textContent,
    /Not connectable yet.*Waiting for setup\./u
  );
  assert.equal(first.container.querySelector("button"), null);
});

test.each(["missing", "unknown"] as const)(
  "guard status %s blocks sign-in but leaves sign-out and removal available",
  async (guard) => {
    const page = draw({ ...ROW, guard }, () => ({}));
    if (guard === "missing") {
      assert.equal(page.offers("Add another Cloudflare account"), false);
    } else {
      assert.equal(
        page.button("Add another Cloudflare account").disabled,
        true
      );
    }
    await onlyCleanup(page);
  }
);

test.each([
  [
    { guard: "missing" },
    "Not connectable yet",
    "Cloudflare can't be connected here yet.",
  ],
  [
    { mcp_client: "unsupported" },
    "Not connectable yet",
    "Cloudflare can't be connected here yet.",
  ],
  [
    { mcp_client: "not_managing" },
    "Not connectable yet",
    "Cloudflare can't be connected here yet.",
  ],
  [
    { guard: "unknown" },
    "Can't check",
    "Can't check this right now. Try again in a moment.",
  ],
  [
    { mcp_client: "cant_check" },
    "Can't check",
    "Can't check this right now. Try again in a moment.",
  ],
] as const)(
  "%o is said plainly, with Connect off and nothing about what is behind it",
  (part, status, sentence) => {
    const page = draw({ ...EMPTY, ...part }, () => ({}));
    const text = page.container.textContent;
    assert.ok(text.includes(status), text);
    assert.ok(text.includes(sentence), text);
    assert.doesNotMatch(text, INNER);
    // No button that cannot work: an inert one only while it may still be fine.
    if (status === "Can't check") {
      assert.equal(page.button("Connect Cloudflare").disabled, true);
    } else {
      assert.equal(page.container.querySelector("button"), null);
    }
  }
);

test("a list that could not be read says so, never Not connected", () => {
  const page = draw(undefined, () => ({}));
  assert.match(page.container.textContent, /Can't check this right now/u);
  assert.doesNotMatch(page.container.textContent, /Not connected/u);
});

test("every refusal and state is said without what is behind the page", () => {
  for (const code of McpAccountWhy.literals) {
    for (const step of [undefined, ...McpRemovalStep.literals]) {
      const refusal =
        step === undefined
          ? new McpAccountRefused({ code })
          : new McpAccountRefused({ code, step });
      assert.doesNotMatch(refusalWords(refusal), INNER);
      assert.doesNotMatch(manualRefusal(refusal), INNER);
    }
  }
  for (const state of McpAccountState.literals) {
    const said = `${accountWords(own(state)) ?? ""} ${accountLook(own(state)).label ?? ""}`;
    assert.doesNotMatch(said, INNER);
  }
});

test.each(["not_listed", "unapproved"] as const)(
  "an account whose adding stopped (%s) is finished by Sign in again, under its own label",
  async (state) => {
    const page = draw({ ...ROW, accounts: [own(state)] }, () => ({
      attempt: ATTEMPT,
      authorize_url: authorize,
      label: "main",
    }));
    page.press("Sign in again to Cloudflare");
    await settled(() => {
      assert.deepEqual(page.tab.sent, [authorize]);
    });
    assert.deepEqual(started(page.calls), [
      {
        functionId: "connect::mcp-accounts::add",
        payload: { label: "main", resume: true, service: "cloudflare" },
      },
    ]);
  }
);

test("Remove asks once, respects Cancel, and says where an incomplete removal stopped", async () => {
  const page = draw(
    ROW,
    refusing({
      _tag: "McpAccountRefused",
      code: "removal_incomplete",
      step: "sign_out",
    })
  );
  await page.choose(WORK, "Remove…");
  await settled(() => {
    assert.deepEqual(page.asked, ["Remove work at Cloudflare?"]);
  });
  assert.deepEqual(page.calls, []);
  page.answerYes(true);
  await page.choose(WORK, "Remove…");
  assert.equal(
    await alertOf(page),
    "It isn't removed: signing out didn't go through. Remove it again."
  );
  assert.deepEqual(page.calls, [
    {
      functionId: "connect::mcp-accounts::remove",
      payload: { label: "work", service: "cloudflare" },
    },
  ]);
});

test("Sign out calls connect and says so", async () => {
  const page = draw(ROW, () => ({ state: "sign_in_again" }));
  await page.choose(WORK, "Sign out");
  await settled(() => {
    assert.match(page.container.textContent, /Signed out of work\./u);
  });
  assert.deepEqual(page.calls, [
    {
      functionId: "connect::mcp-accounts::sign-out",
      payload: { label: "work", service: "cloudflare" },
    },
  ]);
});

test("a provider link the browser cannot use closes the tab without navigating", async () => {
  const page = draw(ROW, () => ({
    attempt: ATTEMPT,
    authorize_url: "http://mcp.example.com/authorize",
  }));
  await page.choose(WORK, "Sign in again");
  assert.match(await alertOf(page), /isn't an https address/u);
  assert.ok(page.tab.isClosed());
  assert.deepEqual(page.tab.sent, []);
});

test("Sign in again opens a tab for the selected account", async () => {
  const authorize_url =
    "https://mcp.example.com/authorize?server=cloudflare-work";
  const page = draw(ROW, () => ({ attempt: ATTEMPT, authorize_url }));
  await page.choose(WORK, "Sign in again");
  await settled(() => {
    assert.deepEqual(page.tab.sent, [authorize_url]);
  });
  assert.deepEqual(started(page.calls), [
    {
      functionId: "connect::mcp-accounts::sign-in-again",
      payload: { label: "work", service: "cloudflare" },
    },
  ]);
});

const usePageClock = () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
};

test("the visible list follows mcp-client restarts and still refreshes on OAuth return", async () => {
  usePageClock();
  const google = sample.clients.find(({ suite }) => suite === "google");
  assert.ok(google);
  const other = {
    ...google,
    accounts_bound: [],
    client_id: "other-app",
    client_ref: "other",
    default: false,
    name: "Other",
  };
  let row = ROW;
  const page = draw("listed", (id) => {
    switch (id) {
      case mcpAccountsList.id: {
        return { services: [row] };
      }
      case "connect::services::list": {
        return {
          services: [
            ...sample.services,
            service("cloudflare", "Cloudflare", "mcp_client"),
          ],
        };
      }
      case "connect::accounts::list": {
        return { accounts: sample.accounts };
      }
      case "connect::clients::list": {
        return { clients: [other, google] };
      }
      default: {
        throw new Error(`Unexpected call to ${id}`);
      }
    }
  });
  const check = async (disabled: boolean) => {
    const ordinary = page.container.querySelector<HTMLElement>(
      '[data-suite="google"]'
    );
    assert.ok(ordinary);
    assert.equal(ordinary.textContent, "main, work");
    assert.equal(ordinary.dataset.client, "google-app");
    assert.equal(page.button(page.addName()).disabled, disabled);
    assert.equal(
      page.offers(AGAIN)
        ? page.button(AGAIN).disabled
        : await page.isOff(WORK, "Sign in again"),
      disabled
    );
    assert.equal(await page.isOff(WORK, "Sign out"), disabled);
    assert.equal(await page.isOff(WORK, "Remove…"), disabled);
  };
  await settled(async () => {
    await check(false);
  });
  assert.equal(document.hidden, false);
  const changed = async (mcp_client: McpRow["mcp_client"], ms: number) => {
    row = { ...ROW, mcp_client };
    await act(async () => {
      await page.client.fire(stepsWorkersChanged.id, {});
      await vi.advanceTimersByTimeAsync(ms);
    });
  };
  await changed("cant_check", 0);
  await settled(async () => {
    await check(true);
    assert.match(page.container.textContent, /Can't check this right now/u);
  });
  // The second change within a second is read when that second is over.
  await changed("ready", 1000);
  await settled(async () => {
    await check(false);
  });
  assert.doesNotMatch(
    page.container.textContent,
    /Can't check this right now/u
  );
  assert.match(page.container.textContent, /workConnected/u);
  row = {
    ...ROW,
    accounts: ROW.accounts.map((entry) =>
      entry.by === "connect" ? { ...entry, state: "sign_in_again" } : entry
    ),
  };
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
    // The list was read a moment ago: a return within that second is read when it is over.
    await vi.advanceTimersByTimeAsync(1000);
  });
  await settled(() => {
    assert.match(page.container.textContent, /workNeeds sign-in/u);
  });
  await check(false);
  const reads = () =>
    page.calls.filter(({ functionId }) => functionId === mcpAccountsList.id)
      .length;
  assert.equal(reads(), 4);
  page.unmount();
  await vi.waitFor(() => {
    assert.equal(page.client.observers.length, 0);
  });
  // Move past the return window so a leaked focus listener would read again.
  await vi.advanceTimersByTimeAsync(2000);
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    await page.client.fire(stepsWorkersChanged.id, {});
  });
  assert.equal(reads(), 4);
});

/** Whether an account can be connected: the button is there and not inert. */
const connects = (page: ReturnType<typeof draw>) =>
  page.offers(page.addName()) && !page.button(page.addName()).disabled;

const advance = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

test.each([
  "registered",
  "still down",
  "closed",
  "slow reply",
  "already ready",
  "still starting",
] as const)(
  "worker announcements before the list is ready get one delayed check while mounted (%s)",
  async (outcome) => {
    usePageClock();
    // A client that is just starting does not count connect among its managers yet.
    const unready =
      outcome === "still starting" ? "not_managing" : "cant_check";
    let ready = true;
    let reads = 0;
    const slow = Promise.withResolvers<{ services: McpRow[] }>();
    const page = draw("listed", async (id) => {
      if (id === mcpAccountsList.id) {
        reads += 1;
        if (outcome === "slow reply" && reads === 3) {
          return await slow.promise;
        }
        return {
          services: [ready ? ROW : { ...ROW, mcp_client: unready }],
        };
      }
      if (id === "connect::services::list") {
        return {
          services: [service("cloudflare", "Cloudflare", "mcp_client")],
        };
      }
      return id === "connect::clients::list"
        ? { clients: [] }
        : { accounts: [] };
    });
    await advance(0);
    assert.equal(document.hidden, false);
    assert.equal(page.button(page.addName()).disabled, false);
    assert.equal(reads, 1);
    const announce = async (count: number) => {
      await act(async () => {
        await page.client.fire(stepsWorkersChanged.id, {});
      });
      // A second announcement within a second is read when that second is over.
      await advance(1000);
      assert.equal(reads, count);
      assert.equal(connects(page), ready);
    };
    // The connection and metadata can both arrive before the list functions.
    ready = false;
    await announce(2);
    ready = outcome === "already ready";
    await announce(3);
    if (outcome === "closed") {
      page.unmount();
    }
    ready = outcome !== "still down";
    if (outcome === "slow reply") {
      await advance(3000);
      assert.equal(reads, 3);
      await act(async () => {
        slow.resolve({ services: [{ ...ROW, mcp_client: "cant_check" }] });
        await slow.promise;
      });
    }
    await advance(1500);
    if (outcome === "closed") {
      assert.equal(page.client.observers.length, 0);
      assert.equal(reads, 3);
      return;
    }
    assert.equal(connects(page), ready);
    assert.equal(reads, outcome === "already ready" ? 3 : 4);
    await advance(60_000);
    assert.equal(reads, outcome === "already ready" ? 3 : 4);
  }
);

test("the row reads again after sign-out and when the person returns from OAuth", async () => {
  let connected = true;
  const client = fakeConsole((id) => {
    if (id === "connect::mcp-accounts::sign-out") {
      connected = false;
      return { state: "sign_in_again" };
    }
    assert.equal(id, "connect::mcp-accounts::list");
    return {
      services: [
        {
          ...ROW,
          accounts: [
            {
              by: "connect",
              label: "work",
              server: "cloudflare-work",
              state: connected ? "connected" : "sign_in_again",
            },
          ],
        },
      ],
    };
  });
  const registry = client.registry();
  onTestFinished(registry.mount(mcpAccountRows));
  const read = async () => {
    const { services } = await Effect.runPromise(
      AtomRegistry.getResult(registry, mcpAccountRows, {
        suspendOnWaiting: true,
      })
    );
    return services[0]?.accounts[0]?.state;
  };
  assert.equal(await read(), "connected");
  registry.set(signOutMcpAccount, { service: "cloudflare", label: "work" });
  await Effect.runPromise(
    AtomRegistry.getResult(registry, signOutMcpAccount, {
      suspendOnWaiting: true,
    })
  );
  assert.equal(await read(), "sign_in_again");
  connected = true;
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(async () => {
    assert.equal(await read(), "connected");
  });
});

test("refusing worker events still reads the managed list once on return", async () => {
  let row = ROW;
  const client = fakeConsole(() => ({ services: [row] }));
  client.refuseObserve();
  const registry = client.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  registry.mount(mcpAccountRows);
  const readiness = async () => {
    const { services } = await Effect.runPromise(
      AtomRegistry.getResult(registry, mcpAccountRows, {
        suspendOnWaiting: true,
      })
    );
    return services[0]?.mcp_client;
  };
  assert.equal(await readiness(), "ready");
  row = { ...ROW, mcp_client: "cant_check" };
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(async () => {
      assert.equal(await readiness(), "cant_check");
    });
  });
  assert.equal(client.calls.length, 2);
});

test("starting one service's sign-in does not stop another's", async () => {
  const first = Promise.withResolvers<null>();
  const client = fakeConsole(async (id, payload) => {
    if (id !== "connect::mcp-accounts::add") {
      return { services: [] };
    }
    const { service: asked } = Schema.decodeUnknownSync(mcpAccountsAdd.input)(
      payload
    );
    if (asked === "cloudflare") {
      await first.promise;
    }
    return {
      attempt: ATTEMPT,
      authorize_url: `${authorize}?for=${asked}`,
      label: "main",
    };
  });
  const registry = client.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  const start = async (id: string) => {
    const ask = connectMcpAccount(id);
    registry.mount(ask);
    registry.set(ask, { label: "main", service: id, taken: [] });
    const { authorize_url } = await Effect.runPromise(
      AtomRegistry.getResult(registry, ask, { suspendOnWaiting: true })
    );
    return authorize_url;
  };
  const cloudflare = start("cloudflare");
  assert.equal(await start("notion"), `${authorize}?for=notion`);
  first.resolve(null);
  assert.equal(await cloudflare, `${authorize}?for=cloudflare`);
});

const generation = "a".repeat(32);
const accessRow = (
  state: "connected" | "sign_in_again" | "unknown"
): McpRow => ({
  ...ROW,
  accounts: [
    {
      by: "connect",
      label: "work",
      server: "cloudflare-work",
      state,
      access:
        state === "connected"
          ? { state: "off", generation, revision: "shown" }
          : { state: "unknown", revision: "shown" },
    },
  ],
});

test("allowing all agents requires confirmation of the displayed sign-in", async () => {
  const page = draw(accessRow("connected"), () => ({ granted: true }));
  page.press("Allow agent reads for work");
  await settled(() => {
    assert.equal(page.asked.length, 1);
  });
  assert.deepEqual(page.calls, []);
  page.answerYes(true);
  page.press("Allow agent reads for work");
  await settled(() => {
    assert.equal(page.calls.length, 1);
  });
  assert.deepEqual(page.calls[0], {
    functionId: "connect::mcp-grants::grant",
    payload: {
      service: "cloudflare",
      label: "work",
      generation,
      revision: "shown",
    },
  });
});

test("a saved grant says to sign in again when the account requires it", () => {
  const page = draw(accessRow("sign_in_again"), () => ({}));
  const text = page.container.textContent;
  assert.match(text, /workNeeds sign-in/u);
  assert.match(
    text,
    /Agents were allowed to read here\. Sign in again to check that\./u
  );
  assert.doesNotMatch(text, /Can't check that right now/u);
  assert.equal(page.button("Stop agent access for work").disabled, false);
  assert.doesNotMatch(text, /Allow agent reads/u);
});

test("stop is available even when the guard or mcp-client cannot answer", async () => {
  const page = draw(
    { ...accessRow("unknown"), guard: "unknown", mcp_client: "cant_check" },
    () => ({ stopped: true })
  );
  const text = page.container.textContent;
  assert.match(text, /workCan't check/u);
  assert.match(
    text,
    /Agents were allowed to read here\. Can't check that right now\./u
  );
  assert.doesNotMatch(text, /Allow agent reads/u);
  page.press("Stop agent access for work");
  await settled(() => {
    assert.equal(page.calls.length, 1);
  });
  assert.deepEqual(page.calls[0], {
    functionId: "connect::mcp-grants::stop",
    payload: { service: "cloudflare", label: "work" },
  });
});

test("a stale entry keeps Stop available while it waits for removal", async () => {
  const page = draw(
    {
      ...ROW,
      accounts: [
        {
          by: "connect",
          label: "work",
          server: "cloudflare-work",
          state: "remove_and_add",
          access: { state: "unknown", revision: "saved" },
        },
      ],
    },
    () => ({ stopped: true })
  );
  assert.equal(page.button("Remove work at Cloudflare").disabled, false);
  assert.equal(page.offers(AGAIN), false);
  assert.equal(
    page.container.querySelector('[aria-label="Allow agent reads for work"]'),
    null
  );
  page.press("Stop agent access for work");
  await settled(() => {
    assert.equal(page.calls.length, 1);
  });
  assert.equal(page.calls[0]?.functionId, "connect::mcp-grants::stop");
});
