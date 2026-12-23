// @vitest-environment happy-dom
// One service can belong on both tabs. Signing its one signed-out account in again must leave the
// service on Connected and the other accounts as they were.
import assert from "node:assert/strict";

import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import { signInReadiness } from "../../src/contracts.ts";
import type { Account } from "../../ui/src/suites.ts";
import { answers, service, withReadiness } from "../service-answers.ts";
import { mountConnections } from "./connections-page.ts";
import { accountsIn, fix, lineOf, send } from "./flow-dom.ts";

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
  proof: "proved",
  status: "connected",
}));

test("one of a hundred accounts needs a sign-in and gets it by its own name", async () => {
  const reply = answers([]);
  const starts: unknown[] = [];
  let listed: readonly Account[] = accounts.map((entry) =>
    entry.account === "desk-100"
      ? { ...entry, status: "needs_sign_in" as const }
      : entry
  );
  const client = fakeConsole(
    withReadiness((id, payload) => {
      switch (id) {
        case "connect::services::list": {
          return { services: [tasks] };
        }
        case "connect::accounts::list": {
          return { accounts: listed };
        }
        case "connect::keeper::status": {
          return { keeper: "server", state: "working" };
        }
        case "connect::mcp-accounts::list":
        case "connect::steps::list": {
          return { services: [] };
        }
        case "connect::accounts::sign-in-here": {
          starts.push(payload);
          return {
            account: "desk-100",
            attempt: "try-1",
            expires_at: "2100-01-01T00:00:00Z",
            outcome: "opened",
            tab: "tab-1",
          };
        }
        case "connect::accounts::attempt": {
          return { service: "tasks", state: "waiting" };
        }
        default: {
          return reply(id, payload);
        }
      }
    })
  );
  const { container } = await mountConnections(client, { panels: true });
  await vi.waitFor(() => {
    assert.ok(
      client.calls.some(({ functionId }) => functionId === signInReadiness.id)
    );
  });
  const tabs = () =>
    [...container.querySelectorAll<HTMLElement>('[role="tab"]')].filter(
      ({ textContent }) => textContent !== ""
    );
  const select = (label: string) => {
    const tab = tabs().find(({ textContent }) => textContent === label);
    assert.ok(tab, label);
    act(() => {
      tab.click();
    });
  };
  const waiting = () =>
    [...container.querySelectorAll("button")].flatMap((button) => {
      const name = button.getAttribute("aria-label") ?? "";
      return name.startsWith("Sign in again: ") ? [name] : [];
    });
  assert.deepEqual(accountsIn(container), names);
  select("Connected1");
  assert.deepEqual(accountsIn(container), names);
  select("Needs attention1");
  assert.deepEqual(accountsIn(container), names);
  // Once in the list at the top, and once on its row.
  assert.deepEqual(
    [...new Set(waiting())],
    ["Sign in again: Tasks (desk-100)", "Sign in again: desk-100"]
  );
  await fix(container, "desk-100", "Sign in again");
  await send();
  await vi.waitFor(() => {
    assert.deepEqual(starts, [
      { account: "desk-100", again: true, service: "tasks" },
    ]);
  });
  listed = accounts;
  await act(async () => {
    await client.fire("connect::accounts::on-changed", {
      account: "desk-100",
      service: "tasks",
      status: "connected",
    });
  });
  await vi.waitFor(() => {
    assert.deepEqual(
      tabs().map(({ textContent }) => textContent),
      ["All", "Needs attention", "Connected1", "Available"]
    );
  });
  select("Connected1");
  assert.deepEqual(accountsIn(container), names);
  assert.match(lineOf(container, "desk-100").textContent, /Connected/u);
  assert.deepEqual(waiting(), []);
});
