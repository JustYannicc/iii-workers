// @vitest-environment happy-dom
import assert from "node:assert/strict";

import type { PageRegistration, PageRenderProps } from "@iii-dev/console-ui";
import { constVoid } from "effect/Function";
import { fakeConsole } from "iii-effect-ui/testing";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test } from "vitest";

import { registerPages } from "../../ui/src/register.tsx";
import { RowDialogs } from "../../ui/src/row-dialogs.ts";
import {
  answers,
  apps,
  keyAccount,
  listed,
  service,
} from "../service-answers.ts";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const mount = async (registered = false) => {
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
      case "connect::services::list": {
        return {
          services: registered
            ? [...listed.services, service("withings", "Withings", "sign_in")]
            : listed.services,
          unserved: [
            ...(listed.unserved ?? []),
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
  const pages = new Map<string, PageRegistration>();
  registerPages(
    {
      iii: client.iii,
      components: {},
      pages: {
        register: (page) => {
          pages.set(page.id, page);
          return constVoid;
        },
      },
    },
    {
      PageShell: ({ children }) => createElement("div", null, children),
      PageHeader: ({ title }) => createElement("h1", null, title),
      PageMain: ({ children }) => createElement("main", null, children),
      LiveRegion: () => null,
      Confirmation: ({ children }) =>
        createElement(
          RowDialogs,
          {
            value: {
              ConfirmDialog: () => null,
              confirm: async () => await Promise.resolve(false),
            },
          },
          children
        ),
    }
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  const open = async (id: string, worker?: string) => {
    const page = pages.get(id);
    assert.ok(page);
    await act(async () => {
      const props: PageRenderProps = { panelSide: "left", tabId: id };
      if (worker !== undefined) {
        props.panelContext = { id: 1, pageId: id, context: { worker } };
      }
      root.render(createElement(page.render, props));
      await Promise.resolve();
    });
    assert.equal(container.querySelector("h1")?.textContent, page.title);
  };
  await open("connect-accounts");
  return { container, open, calls: client.calls };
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
  assert.match(
    container.querySelector("form")?.textContent ?? "",
    /Key labelCreate key/u
  );
});

test("one searchable list includes installed apps, sign-ins and stored descriptions", async () => {
  const { container, open } = await mount();
  const search = container.querySelector<HTMLInputElement>(
    'input[type="search"]'
  );
  assert.ok(search);
  const find = (value: string) => {
    const native:
      | { readonly set?: (this: HTMLInputElement, next: string) => void }
      | undefined = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    );
    act(() => {
      assert.ok(native?.set);
      native.set.call(search, value);
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const list = () => {
    const items = container.querySelectorAll('[role="tabpanel"] > ul');
    assert.equal(items.length, 1);
    return items[0];
  };
  find("  WiTHiNGs  ");
  assert.match(list()?.textContent ?? "", /Withings.*Sign-in unavailable/u);
  assert.doesNotMatch(
    container.textContent,
    /Needs an account|no sign-in for it|Old calendar|Gateway/u
  );
  assert.equal(list()?.querySelector("button, a, input"), null);
  find("old cal");
  assert.ok(list()?.querySelector('[aria-label="Remove Old calendar"]'));
  find("personal");
  assert.match(list()?.textContent ?? "", /WhatsApp/u);
  find("exa-2");
  assert.match(list()?.textContent ?? "", /Exa/u);
  find("absent service");
  assert.match(container.textContent, /No matches/u);
  await open("connect-accounts", "gateway");
  assert.equal(search.value, "");
  assert.ok(
    document.activeElement?.querySelector(
      'a[href="#/configuration/workers/gateway"]'
    )
  );
  assert.match(list()?.textContent ?? "", /Gateway.*Old calendar.*Withings/u);
});

test("a registered Withings sign-in replaces the unavailable installation", async () => {
  const { container } = await mount(true);
  const titles = [...container.querySelectorAll("h3")].filter(
    (title) => title.textContent === "Withings"
  );
  assert.equal(titles.length, 1);
  const row = titles[0]?.closest("li");
  assert.ok(row);
  assert.doesNotMatch(row.textContent, /Sign-in unavailable/u);
  assert.ok(
    [...row.querySelectorAll("button")].some(
      (button) => button.textContent === "Connect Withings" && !button.disabled
    )
  );
});
