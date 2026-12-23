// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { ConsolePage, useAtomSet, useAtomValue } from "iii-effect-ui/react";
import { fakeConsole } from "iii-effect-ui/testing";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test, vi } from "vitest";

import { AccountOptions } from "../../ui/src/account-options.tsx";
import { AccountLabels } from "../../ui/src/account-services.tsx";
import { declaredAccountLine } from "../../ui/src/declared.ts";
import { accountTitle } from "../../ui/src/look.ts";
import { rowOffers } from "../../ui/src/next-step.ts";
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

const start = "https://engine.example.com/connect/start?service=tasks";
const names = ["home", "work"];
/** `read` is a label the rows show, by which a test knows that this very answer is on the page. */
const listed = (chosen: string, read: string, pending = false) => ({
  accounts: names.map((account) => ({
    account,
    connected_at: "2026-02-21T09:00:00Z",
    default: account === chosen,
    ...(account === chosen && !pending && { delivers: true }),
    ...(account === chosen && pending && { delivery_pending: true }),
    identity: { id: account, name: `${account}@example.com` },
    labels: [read],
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

/** Waits until the page shows an answer: asked for is not yet drawn. A re-read may be a second away. */
const showsAnswer = async (read: string) => {
  await vi.waitFor(
    () => {
      assert.ok(row("Office").includes(read));
    },
    { timeout: 5000 }
  );
};

const assertPending = () => {
  assert.ok(row("Office").includes("previous account may still be in use"));
  assert.ok(!row("Personal").includes("Active"));
  assert.ok(!row("Office").includes("Active"));
};

test("Make active waits for a check to confirm the switch after a failed copy", async () => {
  const list = "connect::accounts::list";
  const choose = "connect::accounts::set-default";
  const choice = { service: "tasks", account: "work" };
  const answers = new Map<string, unknown>([
    [list, listed("home", "first read")],
    ["connect::limits", { accounts: [] }],
    [choose, choice],
    ["connect::services::list", { services: [service] }],
    ["connect::clients::list", { clients: [] }],
  ]);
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
      createElement(ConsolePage, { host, children: createElement(Accounts) })
    );
    await Promise.resolve();
  });

  await showsAnswer("first read");
  assert.ok(row("Personal").includes("Active"));
  assert.ok(!row("Office").includes("Active"));
  await act(async () => {
    const button = more("Office");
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
  // The menu is what the person can do, never a list of what is not known.
  assert.doesNotMatch(
    activate.closest('[role="menu"]')?.textContent ?? "",
    /limit/iu
  );
  await act(async () => {
    activate.click();
    await Promise.resolve();
  });
  const choices = () =>
    host.calls
      .filter((call) => call.functionId === choose)
      .map((call) => call.payload);
  assert.deepEqual(choices(), [choice]);

  // fire delivers the observer notification for the click, without issuing a second write.
  answers.set(list, listed("work", "after the click", true));
  await act(async () => {
    await host.fire(choose, choice);
  });
  await showsAnswer("after the click");
  assertPending();

  const check = async (read: string, pending: boolean) => {
    answers.set(list, listed("work", read, pending));
    await act(async () => {
      await host.fire("connect::accounts::on-checks-finished", {});
    });
    await showsAnswer(read);
  };
  await check("still copying", true);
  assertPending();
  await check("copied", false);
  assert.ok(!row("Office").includes("previous account may still be in use"));
  assert.ok(!row("Personal").includes("Active"));
  assert.ok(row("Office").includes("Active"));
  assert.deepEqual(choices(), [choice]);
});
