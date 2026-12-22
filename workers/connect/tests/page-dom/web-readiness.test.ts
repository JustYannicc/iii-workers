// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import type { Account } from "../../ui/src/suites.ts";
import { answers, service } from "../service-answers.ts";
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
  const client = fakeConsole((id, payload) => {
    switch (id) {
      case "connect::mcp-accounts::list": {
        return { services: [] };
      }
      case "connect::services::list": {
        return { services: [{ ...network, accounts: again ? ["home"] : [] }] };
      }
      case "connect::accounts::list": {
        return { accounts: again ? [home] : [] };
      }
      case "connect::accounts::web-can-sign-in": {
        return readiness;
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
  });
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
    assert.equal(page.button("Continue the Network sign-in").disabled, false);
  };
  return { blocked, start };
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
