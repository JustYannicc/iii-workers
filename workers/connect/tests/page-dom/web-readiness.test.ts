// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import { stepsWorkersChanged } from "../../src/contracts.ts";
import type { Account } from "../../ui/src/suites.ts";
import { answers, service, withReadiness } from "../service-answers.ts";
import { mountConnections, searchList } from "./connections-page.ts";

const network = service("network", "Network", "web");
const home: Account = {
  account: "home",
  connected_at: "2026-01-01T00:00:00Z",
  default: true,
  identity: { id: "network:home", name: "home" },
  labels: [],
  named: true,
  scopes: [],
  service: network.id,
  services: [network.id],
  sign_in_url: network.sign_in_url,
  status: "connected",
};

const menu = () => [
  ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
];
const reconnect = () => menu().find((item) => item.textContent === "Reconnect");

const draw = async (again: boolean, readiness: Promise<object>) => {
  const other = answers([]);
  let unavailable = false;
  let check = readiness;
  const client = fakeConsole(
    withReadiness((id, payload) => {
      switch (id) {
        case "connect::mcp-accounts::list": {
          return { services: [] };
        }
        case "connect::services::list": {
          if (unavailable) {
            throw new Error("unavailable");
          }
          return {
            services: [{ ...network, accounts: again ? ["home"] : [] }],
          };
        }
        case "connect::accounts::list": {
          return { accounts: again ? [home] : [] };
        }
        case "connect::accounts::web-can-sign-in": {
          return check;
        }
        case "connect::accounts::web-sign-in": {
          return {
            account: again ? "home" : "main",
            state: "signing_in",
            tab: "tab-1",
            attempt: "try-1",
          };
        }
        case "connect::accounts::attempt": {
          return { service: network.id, state: "waiting" };
        }
        default: {
          return other(id, payload);
        }
      }
    })
  );
  const page = await mountConnections(client, { panels: true });
  const { list, find } = searchList(page.container);
  find(network.name);
  const starts = () =>
    client.calls.flatMap(({ functionId, payload }) =>
      functionId === "connect::accounts::web-sign-in" ? [payload] : []
    );
  const blocked = async (why: RegExp) => {
    await vi.waitFor(() => {
      assert.match(list()?.textContent ?? "", why);
    });
    assert.doesNotMatch(
      list()?.textContent ?? "",
      /Connect Network|Sign in again/u
    );
    if (again) {
      await page.press("More for home at Network");
      assert.ok(menu().length > 0);
      assert.equal(reconnect(), undefined);
      await page.press("More for home at Network");
    }
    assert.deepEqual(starts(), []);
    assert.deepEqual(page.opened, []);
  };
  const start = async () => {
    if (again) {
      await page.press("More for home at Network");
      const action = reconnect();
      assert.ok(action);
      await act(async () => {
        action.click();
        await Promise.resolve();
      });
    } else {
      await page.press("Connect Network");
    }
    await vi.waitFor(() => {
      assert.deepEqual(page.opened, [
        { pageId: "browser", context: { sessionId: "tab-1" } },
      ]);
    });
    assert.deepEqual(starts(), [
      again
        ? { account: "home", again: true, service: network.id }
        : { service: network.id },
    ]);
    assert.equal(page.button("I'm signed in to Network").disabled, false);
  };
  const refresh = async (answer?: Promise<object>) => {
    unavailable = answer === undefined;
    check = answer ?? readiness;
    await act(async () => {
      await client.fire("connect::accounts::on-changed", {
        account: "main",
        service: "tasks",
        status: "connected",
        message: "",
        at: home.connected_at,
      });
      // Another service's account asks nobody anything; a worker that comes or goes does.
      await client.fire(stepsWorkersChanged.id, {});
    });
  };
  return { blocked, start, refresh, press: page.press, calls: page.calls };
};

for (const again of [false, true]) {
  const action = again ? "Reconnect" : "Connect";
  test(`${action} waits for readiness and opens the website in the Browser panel`, async () => {
    const check = Promise.withResolvers<object>();
    const page = await draw(again, check.promise);
    await page.blocked(/Checking whether sign-in is available/u);
    await act(async () => {
      check.resolve({ ready: true });
      await Promise.resolve();
    });
    await page.start();
  });

  for (const [why, words] of [
    ["browser_unavailable", /browser is not answering/u],
    ["unknown_site", /isn't set up on this server/u],
    ["other", /cannot start right now/u],
    ["not_answered", /did not answer just now/u],
  ] as const) {
    test(`${action} explains ${why} and offers no website sign-in`, async () => {
      const page = await draw(again, Promise.resolve({ ready: false, why }));
      await page.blocked(words);
    });
  }
}

const accountName = () =>
  document.querySelector<HTMLInputElement>('[role="dialog"] input');

test("asking again when a worker comes keeps what is typed in an open form", async () => {
  const page = await draw(true, Promise.resolve({ ready: true }));
  await page.press("Rename home at Network");
  const field = accountName();
  assert.ok(field);
  const native:
    | { set?: (this: HTMLInputElement, value: string) => void }
    | undefined = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value"
  );
  const setValue = native?.set;
  assert.ok(setValue);
  act(() => {
    setValue.call(field, "second");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const next = Promise.withResolvers<object>();
  await page.refresh(next.promise);
  await vi.waitFor(() => {
    assert.equal(
      page.calls.filter(
        (call) => call.functionId === "connect::accounts::sign-in-readiness"
      ).length,
      2
    );
  });
  assert.equal(accountName()?.value, "second");
  await act(async () => {
    next.resolve({ ready: true });
    await Promise.resolve();
  });
  assert.equal(accountName()?.value, "second");
});

test("a failed refresh explains why the previously ready website is blocked", async () => {
  const page = await draw(true, Promise.resolve({ ready: true }));
  await page.refresh();
  await page.blocked(/couldn't check website sign-in/iu);
});
