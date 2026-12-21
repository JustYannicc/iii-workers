// @vitest-environment happy-dom
// One service can belong on both tabs. Reconnecting its last account must
// leave the service on Connected and the other accounts as they were.
import assert from "node:assert/strict";

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test } from "vitest";

import { ReadinessContext } from "../../ui/src/here.ts";
import { accountTitle, reconnectPlace } from "../../ui/src/look.ts";
import { rowOffers } from "../../ui/src/next-step.ts";
import { catalogue } from "../../ui/src/service-list.ts";
import { Services } from "../../ui/src/services.tsx";
import { PrivateTab } from "../../ui/src/sign-in-buttons.tsx";
import type { Account, Action } from "../../ui/src/suites.ts";
import { service } from "../service-answers.ts";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const names = Array.from(
  { length: 100 },
  (_, index) => `desk-${String(index + 1).padStart(3, "0")}`
);
const tasks = { ...service("tasks", "Tasks", "sign_in"), accounts: names };
const accounts = names.map((account): Account => ({
  account,
  connected_at: "2026-03-01T09:00:00Z",
  default: account === "desk-001",
  identity: { id: account, name: `${account}@example.com` },
  labels: [],
  named: true,
  scopes: [],
  service: tasks.id,
  services: [tasks.id],
  sign_in_url: `/connect/start?service=tasks&account=${account}`,
  status: "connected",
}));

test("one of a hundred accounts needs attention and reconnects by its own name", () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  const starts: Action[] = [];
  const show = (current: readonly Account[]) => {
    const { rows } = catalogue(
      { accounts: current, clients: [], services: [tasks] },
      [],
      [],
      undefined
    );
    act(() => {
      root.render(
        createElement(
          ReadinessContext,
          { value: new Map([[tasks.id, { ready: true }]]) },
          createElement(Services, {
            rows,
            refused: [],
            onStart: (_, action) => {
              starts.push(action);
            },
            renderMcp: () => null,
            renderStep: () => null,
            render: (suite, onStart) =>
              createElement(
                "section",
                { key: suite.id },
                suite.accounts.map((row) => {
                  const { title } = accountTitle(row);
                  return createElement(
                    "div",
                    { key: row.account, "data-account": title },
                    reconnectPlace(suite, row).onRow &&
                      row.again !== undefined &&
                      createElement(PrivateTab, {
                        action: row.again,
                        label: title,
                        onStart,
                        suite,
                      })
                  );
                })
              ),
          })
        )
      );
    });
    const [suite] = rows[0]?.suites ?? [];
    assert.ok(suite);
    assert.equal(rowOffers(suite), "another");
  };
  const select = (label: string) => {
    const tab = [
      ...container.querySelectorAll<HTMLElement>('[role="tab"]'),
    ].find((button) => button.textContent === label);
    assert.ok(tab, label);
    act(() => {
      tab.click();
    });
  };
  // A tab can stay mounted while the next one opens.
  const selected = () => {
    const id = container
      .querySelector('[role="tab"][aria-selected="true"]')
      ?.getAttribute("aria-controls");
    assert.ok(id !== undefined && id !== null);
    const panel = document.querySelector(`#${id}`);
    assert.ok(panel);
    return panel;
  };
  const visible = () =>
    [...selected().querySelectorAll<HTMLElement>("[data-account]")].map(
      (node) => node.dataset.account
    );
  show(
    accounts.map((entry) =>
      entry.account === "desk-100"
        ? { ...entry, status: "needs_sign_in" }
        : entry
    )
  );
  assert.deepEqual(visible(), names);
  select("Connected1");
  assert.deepEqual(visible(), names);
  select("Needs attention1");
  assert.deepEqual(visible(), names);
  const reconnect = selected().querySelectorAll("[data-account] button");
  assert.equal(reconnect.length, 1);
  const [button] = reconnect;
  assert.ok(button instanceof HTMLButtonElement);
  assert.equal(button.getAttribute("aria-label"), "desk-100");
  act(() => {
    button.click();
  });
  assert.deepEqual(starts, [
    {
      kind: "sign-in",
      input: { service: "tasks", account: "desk-100", again: true },
    },
  ]);
  show(accounts);
  assert.deepEqual(visible(), []);
  assert.match(selected().textContent, /Nothing needs you/u);
  const tabs = [...container.querySelectorAll('[role="tab"]')].map(
    (tab) => tab.textContent
  );
  assert.deepEqual(tabs, ["All", "Needs attention", "Connected1", "Available"]);
  select("Connected1");
  assert.deepEqual(visible(), names);
  assert.equal(selected().querySelector("[data-account] button"), null);
});
