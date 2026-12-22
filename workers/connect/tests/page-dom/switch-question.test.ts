// @vitest-environment happy-dom
// Make active on the whole Connections page: a service kept on the person's Allow is said to stop
// before anything is sent, inside the account's key sheet as anywhere, and nothing is asked where
// nothing stops.
import assert from "node:assert/strict";

import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { test } from "vitest";

import type { Account, ServiceEntry } from "../../ui/src/suites.ts";
import { mountConnections } from "./connections-page.ts";

const BASE = "https://engine.example.com:3111";
const CHOOSE = "connect::accounts::set-default";

const kept: NonNullable<ServiceEntry["declared"]> = {
  kept_for: "home",
  kind: "key",
  on_allow: true,
  one_copy: true,
  owner: "running",
  readers: "owner",
};

const service = (
  takes: "key" | "sign_in",
  declared: NonNullable<ServiceEntry["declared"]>
): ServiceEntry => ({
  accounts: ["home", "work"],
  declared,
  id: "tasks",
  name: "Tasks",
  sign_in_url: `${BASE}/connect/start?service=tasks`,
  suite: "tasks",
  suite_name: "Tasks",
  takes,
});

const account = (name: string, more: Partial<Account> = {}): Account => ({
  account: name,
  connected_at: "2026-02-20T09:00:00Z",
  default: name === "home",
  ...(name === "home" && { delivers: true }),
  identity: { id: name, name: `${name}@example.com` },
  labels: [],
  scopes: [],
  service: "tasks",
  services: ["tasks"],
  sign_in_url: `${BASE}/connect/start?service=tasks&account=${name}`,
  status: "connected",
  ...more,
});

const click = async (element: Element | null | undefined) => {
  assert.ok(element instanceof HTMLElement);
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
};

/** The page over one service with two accounts, and what it sent to make one active. */
const page = async (listed: ServiceEntry) => {
  const lists = { accounts: [account("home"), account("work")] };
  const client = fakeConsole((id) => {
    switch (id) {
      case "connect::services::list":
      case "connect::steps::list": {
        return { services: id === "connect::steps::list" ? [] : [listed] };
      }
      case "connect::accounts::list": {
        return lists;
      }
      case "connect::clients::list": {
        return { clients: [] };
      }
      case "connect::connections::list": {
        return { workers: [] };
      }
      case CHOOSE: {
        return { account: "work", service: "tasks" };
      }
      default: {
        return {};
      }
    }
  });
  const drawn = await mountConnections(client);
  await click(drawn.button("More for work@example.com at Tasks"));
  await click(
    [...document.querySelectorAll('[role="menuitem"]')].find(
      (item) => item.textContent === "Make active"
    )
  );
  return {
    chosen: () =>
      client.calls
        .filter(({ functionId }) => functionId === CHOOSE)
        .map(({ payload }) => payload),
    /** The page reads the accounts again, one of them changed. */
    reads: async (work: Partial<Account>) => {
      lists.accounts = [account("home"), account("work", work)];
      await act(async () => {
        await client.fire("connect::accounts::check-all", {});
      });
    },
  };
};

const asked = () => document.querySelector('[role="alertdialog"]');

test.each(["key", "sign_in"] as const)(
  "a service kept on an Allow, by %s, is said to stop before another account is made active",
  async (takes) => {
    const { chosen, reads } = await page(service(takes, kept));
    const said =
      /Tasks stops working on this server at once, until you review and allow it for this account\. Switching back needs a new Allow too\./u;
    assert.match(asked()?.textContent ?? "", said);
    assert.deepEqual(chosen(), []);
    // The account's state changes under the open question, which stays.
    await reads({ last_error: "The last check did not go through." });
    assert.match(asked()?.textContent ?? "", said);
    await reads({ status: "needs_sign_in" });
    assert.match(asked()?.textContent ?? "", said);
    const yes = asked()?.querySelector("button");
    assert.equal(yes?.textContent, "Make active");
    await click(yes);
    assert.deepEqual(chosen(), [{ account: "work", service: "tasks" }]);
  }
);

test("nothing is asked where nothing stops", async () => {
  const { on_allow: _allow, ...moves } = kept;
  const { chosen } = await page(service("key", moves));
  assert.equal(document.querySelectorAll('[role="alertdialog"]').length, 0);
  assert.deepEqual(chosen(), [{ account: "work", service: "tasks" }]);
});
