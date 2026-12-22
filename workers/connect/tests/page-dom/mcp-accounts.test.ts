// @vitest-environment happy-dom
// An MCP server's card on the Connections page, rendered with React in a DOM: each account by its
// label and state, actions only for one added here, the label's rule, Add opening the sign-in in a
// tab opened in the click, why accounts can't be added (the guard, mcp-client), and Remove asked
// once. It calls connect's own functions only, and says refusals in the page's own words.
import assert from "node:assert/strict";

import * as Effect from "effect/Effect";
import { constVoid } from "effect/Function";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { ConsolePage, useAtomValue } from "iii-effect-ui/react";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test, vi } from "vitest";

import { mcpAccountsList, stepsWorkersChanged } from "../../src/contracts.ts";
import type { McpAccountRefused } from "../../src/contracts.ts";
import { sample } from "../../ui/fixtures/sample.ts";
import { GENERIC } from "../../ui/src/failure-words.ts";
import { McpAccountsCard } from "../../ui/src/mcp-accounts-view.tsx";
import type { Confirm, OpenTab } from "../../ui/src/mcp-accounts-view.tsx";
import type { McpRow } from "../../ui/src/mcp-accounts.ts";
import { catalogue } from "../../ui/src/service-list.ts";
import { Services } from "../../ui/src/services.tsx";
import type { Opener, SignInTab } from "../../ui/src/sign-in-tab.ts";
import {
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
  const opener: Opener = {
    host: "console.example.com",
    open: () => (blocked ? null : tab),
  };
  return {
    block: () => {
      blocked = true;
    },
    failNavigation: () => {
      navigationFails = true;
    },
    isClosed: () => closed,
    opener,
    sent,
    tab,
  };
};

/** Waits, inside act, until `check` holds: the card's state settles as its calls answer. */
const settled = async (check: () => void) => {
  await vi.waitFor(async () => {
    // Each look first lets React apply what answered meanwhile.
    await act(async () => {
      await Promise.resolve();
    });
    check();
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
    refused: [],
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
  notYet?: string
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
                service: { ...SERVICE, notYet },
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
  const typeLabel = (text: string) => {
    const field = selected().querySelector("input");
    assert.ok(field);
    const native:
      | { readonly set?: (this: HTMLInputElement, next: string) => void }
      | undefined = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    );
    assert.ok(native?.set, "the DOM has an input value setter");
    const { set } = native;
    act(() => {
      set.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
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
  const submit = () => {
    const form = selected().querySelector("form");
    assert.ok(form);
    act(() => {
      form.requestSubmit();
    });
  };
  return {
    answerYes: (to: boolean) => {
      yes = to;
    },
    asked,
    button,
    calls: client.calls,
    client,
    container,
    press,
    register: async () => {
      await act(async () => {
        await client.fire("connect::services::register");
      });
    },
    select,
    selected,
    submit,
    tab,
    typeLabel,
    unmount,
  };
};

const refusing =
  (refusal: Pick<McpAccountRefused, "_tag" | "code" | "step">): Answer =>
  (id) => {
    throw typedFailure(id, refusal);
  };

test("each account says its state; only one added here offers Sign in again, Sign out and Remove", () => {
  const page = draw(ROW, () => ({}));
  const text = page.container.textContent;
  assert.match(text, /Cloudflare/u);
  assert.match(text, /labSet up by hand in mcp-client/u);
  assert.match(
    text,
    /opsAnother entry set up by hand in mcp-client has this name/u
  );
  assert.match(text, /workConnected/u);
  const labels = [...page.container.querySelectorAll("button")].map(
    (each) => each.getAttribute("aria-label") ?? each.textContent
  );
  assert.deepEqual(labels, [
    "Sign in again to work",
    "Sign out of work",
    "Remove work",
    "Add account",
  ]);
  assert.match(text, /Lowercase letters, digits and dashes, such as work\./u);
});

test("an account that needs removal offers only Remove until it is added again", () => {
  const page = draw(
    {
      ...ROW,
      accounts: [
        {
          by: "connect",
          label: "work",
          server: "cloudflare-work",
          state: "remove_and_add",
        },
      ],
    },
    () => ({})
  );
  assert.match(
    page.container.textContent,
    /Remove this account and add it again/u
  );
  assert.equal(page.button("Sign in again to work").disabled, true);
  assert.equal(page.button("Sign out of work").disabled, true);
  assert.equal(page.button("Remove work").disabled, false);
});

test("Add checks the label first, then opens the sign-in in the tab opened in the click", async () => {
  const page = draw(ROW, (id) =>
    id === "connect::mcp-accounts::add"
      ? {
          attempt: ATTEMPT,
          authorize_url:
            "https://mcp.example.com/authorize?server=cloudflare-home",
          label: "home",
        }
      : {}
  );
  page.typeLabel("Home Office");
  page.submit();
  assert.deepEqual(page.calls, []);
  assert.ok(page.container.querySelector('[aria-invalid="true"]'));
  page.typeLabel("a".repeat(14));
  page.submit();
  assert.deepEqual(page.calls, []);
  assert.match(page.container.textContent, /at most 13 characters/u);
  page.typeLabel("home");
  page.submit();
  await settled(() => {
    assert.deepEqual(page.tab.sent, [
      "https://mcp.example.com/authorize?server=cloudflare-home",
    ]);
  });
  assert.deepEqual(started(page.calls), [
    {
      functionId: "connect::mcp-accounts::add",
      payload: { label: "home", service: "cloudflare" },
    },
  ]);
  assert.equal(page.tab.tab.opener, null);
  await settled(() => {
    assert.equal(page.container.querySelector("input")?.value, "");
  });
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
  page.typeLabel("lab");
  page.submit();
  assert.equal(
    await alertOf(page),
    "An entry with that name was set up by hand in mcp-client, so it's left alone. Pick another name."
  );
  assert.ok(page.tab.isClosed());
});

test("NOT_OWNER on mcp-client's side reads as not set up to let this page manage accounts", async () => {
  const page = draw(
    ROW,
    refusing({ _tag: "McpAccountRefused", code: "not_managing" })
  );
  page.typeLabel("home");
  page.submit();
  assert.match(
    await alertOf(page),
    /isn't set up to let this page manage accounts, or it was just starting\. Try again in a moment\./u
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
        services: [tab === "Available" ? { ...ROW, accounts: [] } : ROW],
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
    assert.equal(page.button("Add account").disabled, false);
  });
  if (tab !== "All") {
    page.select(tab);
  }
  return page;
};

const tryStart = (page: ReturnType<typeof draw>, action: string) => {
  if (action === "add") {
    page.typeLabel("home");
    page.submit();
  } else {
    page.press("Sign in again to work");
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
    tryStart(page, action);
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
    tryStart(page, action);
    await settled(() => {
      assert.deepEqual(page.tab.sent, [authorize]);
      assert.equal(page.button("Add account").disabled, false);
    });
    unavailable = true;
    await checkServiceLeftWithoutAlert(page);
  }
);

test.each([
  ["add", "Available", "name taken", "That name is taken. Pick another."],
  ["sign-in-again", "Needs attention", "unknown refusal", GENERIC],
  [
    "add",
    "Available",
    "invalid link",
    "connect gave a sign-in link that is not an address. Check public_url in connect's settings.",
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
        if (problem === "name taken") {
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
    tryStart(page, action);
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
      "All",
      () => blocked,
      async (id) => await (id === signIn ? again.promise : add.promise)
    );
    tryStart(page, "add");
    page.select("Needs attention");
    page.press("Sign in again to work");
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
    tryStart(page, action);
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
    assert.equal(page.button("Sign in again to work").disabled, true);
    assert.equal(page.button("Sign out of work").disabled, false);
    assert.equal(page.button("Remove work").disabled, false);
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
  page.press("Sign in again to work");
  assert.equal(await alertOf(page), GENERIC);
  assert.ok(page.tab.isClosed());
});

test("a waiting service shows its reason instead of the form and keeps cleanup available", () => {
  const page = draw(ROW, () => ({}), "Waiting for setup.");
  assert.match(page.container.textContent, /Waiting for setup\./u);
  assert.equal(page.container.querySelector("form"), null);
  assert.equal(page.button("Sign in again to work").disabled, true);
  assert.equal(page.button("Sign out of work").disabled, false);
  assert.equal(page.button("Remove work").disabled, false);
});

test("waiting for the guard names the deny entry, and Add is off until it is there", () => {
  const page = draw({ ...ROW, guard: "missing" }, () => ({}));
  assert.match(
    page.container.textContent,
    /Waiting for the guard\. Check that agent-guard is active and its deny list includes mcp::cloudflare-\*::\*\./u
  );
  assert.equal(page.button("Add account").disabled, true);
});

test.each(["missing", "unknown"] as const)(
  "guard status %s blocks sign-in but leaves sign-out and removal available",
  (guard) => {
    const page = draw({ ...ROW, guard }, () => ({}));
    assert.equal(page.button("Sign in again to work").disabled, true);
    assert.equal(page.button("Sign out of work").disabled, false);
    assert.equal(page.button("Remove work").disabled, false);
  }
);

test("mcp-client not answering, or too old, is said, and Add is off", () => {
  const stopped = draw({ ...ROW, mcp_client: "cant_check" }, () => ({}));
  assert.match(
    stopped.container.textContent,
    /Can't check: mcp-client isn't answering/u
  );
  assert.equal(stopped.button("Add account").disabled, true);
  const old = draw({ ...ROW, mcp_client: "unsupported" }, () => ({}));
  assert.match(old.container.textContent, /can't add or remove accounts yet/u);
});

test("Remove asks once, respects Cancel, and says where an incomplete removal stopped", async () => {
  const page = draw(
    ROW,
    refusing({
      _tag: "McpAccountRefused",
      code: "removal_incomplete",
      step: "sign_out",
    })
  );
  page.press("Remove work");
  await settled(() => {
    assert.deepEqual(page.asked, ["Remove work?"]);
  });
  assert.deepEqual(page.calls, []);
  page.answerYes(true);
  page.press("Remove work");
  assert.equal(
    await alertOf(page),
    "Removal stopped: signing out didn't go through. Press Remove again."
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
  page.press("Sign out of work");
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
  page.press("Sign in again to work");
  assert.match(await alertOf(page), /not https/u);
  assert.ok(page.tab.isClosed());
  assert.deepEqual(page.tab.sent, []);
});

test("Sign in again opens a tab for the selected account", async () => {
  const authorize_url =
    "https://mcp.example.com/authorize?server=cloudflare-work";
  const page = draw(ROW, () => ({ attempt: ATTEMPT, authorize_url }));
  page.press("Sign in again to work");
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
  const check = (disabled: boolean) => {
    const ordinary = page.container.querySelector<HTMLElement>(
      '[data-suite="google"]'
    );
    assert.ok(ordinary);
    assert.equal(ordinary.textContent, "main, work");
    assert.equal(ordinary.dataset.client, "google-app");
    assert.equal(page.button("Add account").disabled, disabled);
    assert.equal(page.button("Sign in again to work").disabled, disabled);
    assert.equal(page.button("Sign out of work").disabled, disabled);
    assert.equal(page.button("Remove work").disabled, disabled);
  };
  await settled(() => {
    check(false);
  });
  assert.equal(document.hidden, false);
  const changed = async (mcp_client: McpRow["mcp_client"]) => {
    row = { ...ROW, mcp_client };
    await act(async () => {
      await page.client.fire(stepsWorkersChanged.id, {});
    });
  };
  await changed("cant_check");
  await settled(() => {
    check(true);
    assert.match(page.container.textContent, /mcp-client isn't answering/u);
  });
  await changed("ready");
  await settled(() => {
    check(false);
  });
  assert.doesNotMatch(
    page.container.textContent,
    /mcp-client isn't answering/u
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
    await Promise.resolve();
  });
  await settled(() => {
    assert.match(page.container.textContent, /workSign in again/u);
  });
  check(false);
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
] as const)(
  "worker announcements before the list is ready get one delayed check while mounted (%s)",
  async (outcome) => {
    usePageClock();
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
          services: [ready ? ROW : { ...ROW, mcp_client: "cant_check" }],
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
    assert.equal(page.button("Add account").disabled, false);
    assert.equal(reads, 1);
    const announce = async (count: number) => {
      await act(async () => {
        await page.client.fire(stepsWorkersChanged.id, {});
      });
      await advance(500);
      assert.equal(reads, count);
      assert.equal(page.button("Add account").disabled, !ready);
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
    assert.equal(page.button("Add account").disabled, !ready);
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
  assert.match(text, /workSign in again/u);
  assert.match(
    text,
    /A grant is saved\. Sign in again to check agent access\./u
  );
  assert.doesNotMatch(text, /This sign-in could not be checked/u);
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
  assert.match(text, /A grant is saved\. This sign-in could not be checked\./u);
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
  assert.equal(page.button("Remove work").disabled, false);
  assert.equal(page.button("Sign in again to work").disabled, true);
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
