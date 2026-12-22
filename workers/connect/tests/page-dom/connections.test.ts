// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { test } from "vitest";

import {
  answers,
  apps,
  keyAccount,
  listed,
  service,
} from "../service-answers.ts";
import { mountConnections, searchList } from "./connections-page.ts";

const mount = async (
  withings: "unregistered" | "needed" | "set" = "unregistered"
) => {
  const reply = answers([
    ...apps,
    {
      worker: "gateway",
      needs: [
        { key: { setting: "managementKey" } },
        { key: { setting: "history.adminKey" } },
        { key: { env: "HISTORY_KEY", why: "On the machine." } },
      ],
    },
    { worker: "withings", needs: ["account"] },
    { worker: "home-exit-node", needs: ["account"] },
  ]);
  const client = fakeConsole((id, payload) => {
    switch (id) {
      case "connect::accounts::list": {
        return {
          accounts: [
            ...listed.accounts.map((account) => ({ ...account, named: true })),
            keyAccount("retired"),
          ],
        };
      }
      case "connect::clients::list": {
        if (withings === "unregistered") {
          return reply(id, payload);
        }
        const app = {
          accounts_bound: [],
          default: withings === "set",
          name: "Withings",
          redirect_uri: "https://auth.example.org/connect/callback",
          secret_set: withings === "set",
          services: ["withings"],
          state: withings,
          suite: "withings",
        };
        return {
          clients: [
            withings === "needed"
              ? app
              : { ...app, client_id: "example", client_ref: "fitness" },
          ],
        };
      }
      case "connect::services::list": {
        return {
          services:
            withings === "unregistered"
              ? listed.services
              : [
                  ...listed.services,
                  service("withings", "Withings", "sign_in"),
                ],
          unserved: [
            ...(listed.unserved ?? []),
            {
              id: "old-chat",
              name: "WhatsApp",
              suite: "old-chat",
              suite_name: "WhatsApp",
            },
            {
              id: "cloudflare-dns",
              name: "Cloudflare DNS",
              suite: "cloudflare-dns",
              suite_name: "Cloudflare DNS",
            },
          ],
        };
      }
      case "connect::mcp-accounts::list": {
        return { services: [] };
      }
      case "connect::mcp-clients::shown": {
        return {
          clients: [],
          endpoint: {
            state: "configured",
            auth: "bearer",
            url: "https://example.org/mcp",
          },
        };
      }
      default: {
        return reply(id, payload);
      }
    }
  });
  return await mountConnections(client);
};

test("Connections lists Gateway once and leaves key creation to Coding agents", async () => {
  const { container, open, calls } = await mount();
  assert.doesNotMatch(
    container.textContent,
    /Everything installed|Coding agents|Create key|Key label|Home exit node|Cloudflare DNS|retired/iu
  );
  assert.equal(
    container.querySelectorAll('a[href="#/configuration/workers/gateway"]')
      .length,
    1
  );
  assert.equal(
    container.textContent.match(/Set the key in Gateway settings/gu)?.length,
    1
  );
  assert.equal(
    calls.some(
      ({ functionId }) => functionId === "connect::mcp-clients::shown"
    ),
    false
  );
  await open("connect-coding-agents");
  assert.match(container.textContent, /Give each coding tool/u);
  assert.equal(container.querySelector("form"), null);
});

test("one searchable list includes installed apps, sign-ins and inactive listings", async () => {
  const { container, open, calls } = await mount();
  const { find, list, search } = searchList(container);
  find("1password");
  const vault = list();
  assert.ok(vault);
  assert.equal(vault.children.length, 1);
  assert.equal(vault.querySelectorAll("h3").length, 1);
  assert.equal(vault.querySelector("h3")?.textContent, "1Password");
  assert.equal(
    vault.querySelectorAll('a[aria-label="Sign in to 1Password"]').length,
    1
  );
  assert.equal(
    vault.querySelectorAll(
      'a[href="#/configuration/workers/sample-backend/vault"]'
    ).length,
    1
  );
  const check = vault.querySelector("button");
  assert.ok(check);
  assert.equal(check.textContent, "Check now");
  await act(async () => {
    check.click();
    await Promise.resolve();
  });
  assert.equal(search.value, "1password");
  assert.equal(list()?.children.length, 1);
  assert.match(list()?.textContent ?? "", /Manage access/u);
  assert.deepEqual(
    calls
      .filter(({ functionId }) => functionId === "connect::keeper::status")
      .map(({ payload }) => payload),
    [{ fresh: true }]
  );
  find("  WiTHiNGs  ");
  assert.match(list()?.textContent ?? "", /Withings.*Sign-in unavailable/u);
  assert.doesNotMatch(
    container.textContent,
    /Needs an account|no sign-in for it|Old calendar|Gateway/u
  );
  assert.equal(list()?.querySelector("button, a, input"), null);
  assert.match(container.textContent, /Matching services/u);
  find("old cal");
  assert.ok(
    list()?.querySelector(
      '[aria-label="Remove inactive listing for Old calendar (old)"]'
    )
  );
  find("personal");
  assert.match(list()?.textContent ?? "", /WhatsApp/u);
  find("exa-2");
  assert.match(list()?.textContent ?? "", /Exa/u);
  find("absent service");
  assert.match(container.textContent, /No matches/u);
  await open("connect-accounts", { worker: "gateway" });
  assert.equal(search.value, "");
  assert.ok(
    document.activeElement?.querySelector(
      'a[href="#/configuration/workers/gateway"]'
    )
  );
  assert.match(list()?.textContent ?? "", /Gateway.*Old calendar.*Withings/u);
});

test.each(["needed", "set"] as const)(
  "one Withings row offers the right action when its app is %s",
  async (state) => {
    const { container } = await mount(state);
    const titles = [...container.querySelectorAll("h3")].filter(
      (title) => title.textContent === "Withings"
    );
    assert.equal(titles.length, 1);
    const row = titles[0]?.closest("li");
    assert.ok(row);
    assert.doesNotMatch(row.textContent, /Sign-in unavailable/u);
    const actions = [...row.querySelectorAll("button")].filter(
      (button) =>
        !button.disabled &&
        ["Set up the app", "Connect Withings"].includes(button.textContent)
    );
    assert.deepEqual(
      actions.map((button) => button.textContent),
      [state === "needed" ? "Set up the app" : "Connect Withings"]
    );
  }
);

test("a stale description with a live service’s name stays out of Connected", async () => {
  const { container, calls, prompts } = await mount();
  const remove = container.querySelector<HTMLButtonElement>(
    '[aria-label="Remove inactive listing for WhatsApp (old-chat)"]'
  );
  assert.ok(remove);
  await act(async () => {
    remove.click();
    await Promise.resolve();
  });
  assert.deepEqual(prompts, [
    "Remove the inactive listing for WhatsApp (old-chat)?",
  ]);
  assert.equal(
    calls.some(({ functionId }) => functionId === "connect::services::remove"),
    false
  );
  const tab = [...container.querySelectorAll<HTMLElement>('[role="tab"]')].find(
    (item) => item.textContent.startsWith("Connected")
  );
  assert.ok(tab);
  act(() => {
    tab.click();
  });
  const panel = container.querySelector(
    `[id="${tab.getAttribute("aria-controls")}"]`
  );
  assert.ok(panel);
  assert.match(panel.textContent, /WhatsApp/u);
  assert.doesNotMatch(panel.textContent, /old-chat|Inactive listing/u);
});
