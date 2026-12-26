// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import type { Account } from "../../ui/src/suites.ts";
import { answers, service, withReadiness } from "../service-answers.ts";
import { mountConnections, searchList } from "./connections-page.ts";
import {
  dialogButtons,
  dialogNow,
  dialogText,
  pressInDialog,
  pressInMenu,
} from "./one-dialog.ts";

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
  sign_in_url: "https://engine.example.com/connect/network",
  status: "connected",
};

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
  const { find } = searchList(page.container);
  find(network.name);
  const starts = () =>
    client.calls.flatMap(({ functionId, payload }) =>
      functionId === "connect::accounts::web-sign-in" ? [payload] : []
    );
  const add = async () => {
    await (again
      ? pressInMenu(page.press, "home", "Sign in again")
      : page.press("Add account for Network"));
  };
  /** Asks for the sign-in: the dialog says why there is none, and offers nothing that starts one. */
  const blocked = async (why: RegExp) => {
    if (dialogNow() === undefined) {
      await add();
    }
    await vi.waitFor(() => {
      assert.match(dialogText(), why);
    });
    assert.ok(!dialogButtons().includes("Sign in"));
    assert.deepEqual(starts(), []);
    assert.deepEqual(page.opened, []);
  };
  const start = async () => {
    await vi.waitFor(() => {
      assert.ok(dialogButtons().includes("Sign in"));
    });
    await pressInDialog("Sign in");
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
    // The site is beside the page now, where a dialog would cover it.
    assert.equal(dialogNow(), undefined);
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
    });
  };
  const nowReady = () => {
    check = Promise.resolve({ ready: true });
  };
  return {
    blocked,
    calls: page.calls,
    nowReady,
    press: page.press,
    refresh,
    start,
  };
};

for (const again of [false, true]) {
  const action = again ? "Sign in again" : "Add account";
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
      // Asking again is the one thing to press.
      assert.deepEqual(dialogButtons(), ["Close", "Check again", "Cancel"]);
    });
  }
}

test("once the site can be signed in to, asking again lets the sign-in start", async () => {
  const page = await draw(
    false,
    Promise.resolve({ ready: false, why: "browser_unavailable" })
  );
  await page.blocked(/browser is not answering/u);
  page.nowReady();
  await pressInDialog("Check again");
  await page.start();
});

const accountName = () =>
  document.querySelector<HTMLInputElement>('[role="dialog"] input');

test("asking again when another service changes keeps what is typed in an open form", async () => {
  const page = await draw(true, Promise.resolve({ ready: true }));
  await pressInMenu(page.press, "home", "Rename");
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
