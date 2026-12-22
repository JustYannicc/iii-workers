// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { ConfirmDialog } from "@iii-dev/console-ui";
import { ConsolePage, useAtomSet, useAtomValue } from "iii-effect-ui/react";
import { fakeConsole } from "iii-effect-ui/testing";
import { act, createElement } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test } from "vitest";

import { AccountOptions } from "../../ui/src/account-options.tsx";
import { AccountLabels } from "../../ui/src/account-services.tsx";
import { declaredAccountLine } from "../../ui/src/declared.ts";
import { accountTitle } from "../../ui/src/look.ts";
import { AccountMenu } from "../../ui/src/manage.tsx";
import type { Manage } from "../../ui/src/manage.tsx";
import { rowOffers } from "../../ui/src/next-step.ts";
import { RowDialogs } from "../../ui/src/row-dialogs.ts";
import { makeDefault, shown } from "../../ui/src/state.ts";
import { suitesOf } from "../../ui/src/suites.ts";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// Mount the page's query and controls without the console's frame or dialogs.
const Accounts = () => {
  const { data, error } = useAtomValue(shown);
  const choose = useAtomSet(makeDefault);
  assert.equal(error, null);
  if (data === null) {
    return null;
  }
  const [suite] = suitesOf(data.services, data.accounts, data.clients);
  assert.ok(suite);
  assert.equal(rowOffers(suite), "another");
  return createElement(
    "ul",
    null,
    suite.accounts.map((account) =>
      createElement(
        "li",
        { key: account.account },
        createElement(AccountLabels, { row: account, suite }),
        declaredAccountLine(suite, account),
        createElement(AccountOptions, {
          row: account,
          suite,
          ask: () => assert.fail("unexpected dialog"),
          makeDefault: (selected, target) => {
            choose({
              account: target.account,
              suite: selected,
              who: accountTitle(target).title,
            });
          },
        })
      )
    )
  );
};

const unexpected = () => assert.fail("nothing else is asked of the page");

/** Each account's own menu, with the console's dialogs as an account row has them. */
const Menus = () => {
  const { data } = useAtomValue(shown);
  const choose = useAtomSet(makeDefault);
  const [suite] =
    data === null ? [] : suitesOf(data.services, data.accounts, data.clients);
  if (suite === undefined) {
    return null;
  }
  const manage: Manage = {
    bringIn: unexpected,
    checkImport: unexpected,
    label: unexpected,
    makeDefault: (selected, target) => {
      choose({
        account: target.account,
        suite: selected,
        who: accountTitle(target).title,
      });
    },
    remove: unexpected,
    rename: unexpected,
  };
  return createElement(
    RowDialogs,
    { value: { ConfirmDialog, confirm: unexpected } },
    suite.accounts.map((account) =>
      createElement(AccountMenu, {
        key: account.account,
        manage,
        row: account,
        suite,
      })
    )
  );
};

const start = "https://engine.example.com/connect/start?service=tasks";
const names = ["home", "work"];
const listed = (chosen: string, pending = false) => ({
  accounts: names.map((account) => ({
    account,
    connected_at: "2026-02-21T09:00:00Z",
    default: account === chosen,
    ...(account === chosen && !pending && { delivers: true }),
    ...(account === chosen && pending && { delivery_pending: true }),
    identity: { id: account, name: `${account}@example.com` },
    labels: [],
    display_name: account === "home" ? "Personal" : "Office",
    scopes: [],
    service: "tasks",
    services: ["tasks"],
    sign_in_url: `${start}&account=${account}`,
    status: "connected",
  })),
});

const service = {
  accounts: names,
  declared: { kind: "key", owner: "running", readers: "owner", one_copy: true },
  id: "tasks",
  name: "Tasks",
  suite: "tasks",
  suite_name: "Tasks",
  sign_in_url: start,
  takes: "key",
};

const more = (account: string) => {
  const button = document.querySelector(
    `button[aria-label="More for ${account} at Tasks"]`
  );
  assert.ok(button instanceof HTMLButtonElement, account);
  return button;
};

const row = (account: string) => {
  const item = more(account).closest("li");
  assert.ok(item);
  return item.textContent ?? "";
};

const assertPending = () => {
  assert.ok(row("Office").includes("previous account may still be in use"));
  assert.ok(!row("Personal").includes("Active"));
  assert.ok(!row("Office").includes("Active"));
};

/** The page over a console that answers these functions, and none it was not given. */
const drawPage = async (
  answers: ReadonlyMap<string, unknown>,
  drawn: () => ReactNode = Accounts
) => {
  const host = fakeConsole((id) => {
    assert.ok(answers.has(id), id);
    return answers.get(id);
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  await act(async () => {
    root.render(
      createElement(ConsolePage, { host, children: createElement(drawn) })
    );
    await Promise.resolve();
  });
  return host;
};

/** Opens an account's menu and chooses Make active. */
const makeActive = async (account: string) => {
  await act(async () => {
    const button = more(account);
    button.focus();
    button.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
    );
    await Promise.resolve();
  });
  const activate = [...document.querySelectorAll('[role="menuitem"]')].find(
    (item) => item.textContent === "Make active"
  );
  assert.ok(activate instanceof HTMLElement);
  await act(async () => {
    activate.click();
    await Promise.resolve();
  });
};

test("Make active waits for check-all to confirm the switch after a failed copy", async () => {
  const list = "connect::accounts::list";
  const choose = "connect::accounts::set-default";
  const choice = { service: "tasks", account: "work" };
  const answers = new Map<string, unknown>([
    [list, listed("home")],
    [choose, choice],
    ["connect::services::list", { services: [service] }],
    ["connect::clients::list", { clients: [] }],
  ]);
  const host = await drawPage(answers);

  assert.ok(row("Personal").includes("Active"));
  assert.ok(!row("Office").includes("Active"));
  await makeActive("Office");
  const choices = () =>
    host.calls
      .filter((call) => call.functionId === choose)
      .map((call) => call.payload);
  assert.deepEqual(choices(), [choice]);

  // fire delivers the observer notification for the click, without issuing a second write.
  answers.set(list, listed("work", true));
  await act(async () => {
    await host.fire(choose, choice);
  });
  assertPending();

  const check = async () => {
    const before = host.calls.length;
    await act(async () => {
      await host.fire("connect::accounts::check-all", {});
    });
    assert.ok(
      host.calls.slice(before).some((call) => call.functionId === list)
    );
  };
  await check();
  assertPending();
  answers.set(list, listed("work"));
  await check();
  assert.ok(!row("Office").includes("previous account may still be in use"));
  assert.ok(!row("Personal").includes("Active"));
  assert.ok(row("Office").includes("Active"));
  assert.deepEqual(choices(), [choice]);
});

test("Make active says first which service the server loses, and switches only after the yes", async () => {
  const choose = "connect::accounts::set-default";
  const choice = { service: "tasks", account: "work" };
  const notes = {
    ...service,
    declared: { ...service.declared, kept_for: "home" },
    id: "tasks-notes",
    name: "Notes",
  };
  const { accounts } = listed("home");
  const host = await drawPage(
    new Map<string, unknown>([
      [
        "connect::accounts::list",
        {
          accounts: accounts.map((each) =>
            each.account === "home"
              ? { ...each, services: ["tasks", "tasks-notes"] }
              : each
          ),
        },
      ],
      [choose, choice],
      ["connect::services::list", { services: [service, notes] }],
      ["connect::clients::list", { clients: [] }],
    ]),
    Menus
  );
  const choices = () =>
    host.calls
      .filter((call) => call.functionId === choose)
      .map((call) => call.payload);
  await makeActive("Office");
  const dialog = document.querySelector('[role="alertdialog"]');
  assert.ok(dialog instanceof HTMLElement);
  assert.match(
    dialog.textContent ?? "",
    /Notes stops working on this server at once\. It isn't turned on for this account\./u
  );
  assert.deepEqual(choices(), []);
  const yes = dialog.querySelector("button");
  assert.equal(yes?.textContent, "Make active");
  await act(async () => {
    yes.click();
    await Promise.resolve();
  });
  assert.deepEqual(choices(), [choice]);
});

test("Make active asks nothing when the server loses nothing", async () => {
  const choose = "connect::accounts::set-default";
  const choice = { service: "tasks", account: "work" };
  const host = await drawPage(
    new Map<string, unknown>([
      ["connect::accounts::list", listed("home")],
      [choose, choice],
      ["connect::services::list", { services: [service] }],
      ["connect::clients::list", { clients: [] }],
    ]),
    Menus
  );
  await makeActive("Office");
  assert.equal(document.querySelectorAll('[role="alertdialog"]').length, 0);
  assert.deepEqual(
    host.calls
      .filter((call) => call.functionId === choose)
      .map((call) => call.payload),
    [choice]
  );
});
