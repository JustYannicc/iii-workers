// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { ConsolePage, useAtomValue } from "iii-effect-ui/react";
import { fakeConsole } from "iii-effect-ui/testing";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test } from "vitest";

import { AccountLabels } from "../../ui/src/account-services.tsx";
import { declaredAccountLine } from "../../ui/src/declared.ts";
import { AddButton } from "../../ui/src/key-sheet.tsx";
import { AccountMenu, useManage } from "../../ui/src/manage.tsx";
import { rowOffers } from "../../ui/src/next-step.ts";
import { shown } from "../../ui/src/state.ts";
import { suitesOf } from "../../ui/src/suites.ts";
import type { Account, ServiceEntry } from "../../ui/src/suites.ts";
import { answers, service } from "../service-answers.ts";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// The page's reads, menu and writes, without the console's removal dialog.
const Accounts = () => {
  const { data } = useAtomValue(shown);
  const manage = useManage();
  if (data === null) {
    return null;
  }
  const [suite] = suitesOf(data.services, data.accounts, data.clients);
  assert.ok(suite);
  return createElement(
    "section",
    null,
    createElement(
      "ul",
      null,
      suite.accounts.map((row) =>
        createElement(
          "li",
          { key: row.account },
          createElement(AccountLabels, { row, suite }),
          declaredAccountLine(suite, row),
          createElement(AccountMenu, {
            ConfirmRemoval: () => null,
            manage,
            row,
            suite,
          })
        )
      )
    ),
    rowOffers(suite) === "another" &&
      createElement(AddButton, {
        suite,
        onClick: () => assert.fail("Unexpected add"),
      })
  );
};

const tasks: ServiceEntry = {
  ...service("tasks", "Tasks", "key"),
  accounts: ["home", "work"],
  declared: { kind: "key", owner: "running", readers: "owner", one_copy: true },
};
const account = (name: string): Account => ({
  account: name,
  connected_at: "2026-02-21T09:00:00Z",
  default: false,
  identity: { id: name, name: `${name}@example.com` },
  labels: [],
  named: true,
  scopes: [],
  service: tasks.id,
  services: [tasks.id],
  sign_in_url: tasks.sign_in_url,
  status: "connected",
});

const home = account("home");
const work = account("work");
const choice = { service: tasks.id, account: work.account };
const setDefault = "connect::accounts::set-default";

const mount = async (host: ReturnType<typeof fakeConsole>) => {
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
      createElement(ConsolePage, {
        host,
        children: createElement(Accounts),
      })
    );
    await Promise.resolve();
  });
  const more = (entry: Account) => {
    const button = container.querySelector(
      `button[aria-label="More for ${entry.account} at Tasks"]`
    );
    assert.ok(button instanceof HTMLButtonElement, entry.account);
    return button;
  };
  const row = (entry: Account) => {
    const item = more(entry).closest("li");
    assert.ok(item);
    return item.textContent;
  };
  const add = () =>
    container.querySelector('button[aria-label="Add another Tasks account"]');
  return { add, more, row };
};

const choose = async (button: HTMLButtonElement) => {
  act(() => {
    button.focus();
    button.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
    );
  });
  const actions = document.querySelectorAll<HTMLElement>('[role="menuitem"]');
  const activate = [...actions].find(
    (item) => item.textContent === "Make active"
  );
  assert.ok(activate);
  await act(async () => {
    activate.click();
    await Promise.resolve();
  });
};

test("only a confirmed copy makes the chosen account Active after a retry", async () => {
  const reply = answers([]);
  let reads = 0;
  let accounts: readonly Account[] = [
    { ...home, default: true, delivers: true },
    work,
  ];
  const host = fakeConsole((id, payload) => {
    switch (id) {
      case "connect::accounts::list": {
        reads += 1;
        return { accounts };
      }
      case "connect::services::list": {
        return { services: [tasks] };
      }
      case setDefault: {
        accounts = [home, { ...work, default: true, delivery_pending: true }];
        return choice;
      }
      default: {
        return reply(id, payload);
      }
    }
  });
  const { add, more, row } = await mount(host);
  assert.ok(add());
  assert.match(row(home), /Active/u);
  assert.doesNotMatch(row(work), /Active/u);
  await choose(more(work));
  const switches = () =>
    host.calls.filter(({ functionId }) => functionId === setDefault);
  assert.deepEqual(switches(), [{ functionId: setDefault, payload: choice }]);
  await act(async () => {
    await host.fire(setDefault, choice);
  });
  const pending = () => {
    assert.doesNotMatch(row(home), /Active/u);
    assert.doesNotMatch(row(work), /Active/u);
    assert.match(row(work), /previous account stays in use/u);
  };
  pending();
  const check = async () => {
    const before = reads;
    await act(async () => {
      await host.fire("connect::accounts::check-all", {});
    });
    assert.ok(reads > before, "check-all must refresh the accounts");
  };
  await check();
  pending();
  accounts = [home, { ...work, default: true, delivers: true }];
  await check();
  assert.doesNotMatch(row(home), /Active/u);
  assert.match(row(work), /Active/u);
  assert.doesNotMatch(
    row(work),
    /previous account stays in use|switch didn't complete/u
  );
  assert.ok(add());
  assert.equal(switches().length, 1);
});
