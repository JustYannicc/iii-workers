// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { constVoid } from "effect/Function";
import * as Struct from "effect/Struct";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test } from "vitest";

import { catalogue } from "../../ui/src/service-list.ts";
import { keptSort } from "../../ui/src/service-sort.ts";
import { Services, targetRow } from "../../ui/src/services.tsx";
import type { Account } from "../../ui/src/suites.ts";
import { apps, chat, keyAccount, listed, service } from "../service-answers.ts";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const request = (worker: string, id = 1) => ({
  context: { worker },
  id,
  pageId: "connect-accounts",
});

test("settings can name an installation, a step worker, an alternative or a suite member", () => {
  const { rows } = catalogue(listed, [chat], apps, undefined);
  for (const [worker, name] of [
    ["onepassword", "1Password"],
    ["messages-bridges", "WhatsApp"],
    ["luma-api", "Luma"],
    ["google-maps-geocoding", "Google Maps"],
  ] as const) {
    assert.equal(targetRow(request(worker), rows, listed.services)?.name, name);
  }
});

const back = (id: string) => ({
  context: { attempt: "a-1", service: id },
  id: 1,
  pageId: "connect-accounts",
});

test("a sign-in's tab that came back names the row of its service", () => {
  const { rows } = catalogue(listed, [chat], apps, undefined);
  assert.equal(
    targetRow(back("google-maps-geocoding"), rows, listed.services)?.name,
    "Google Maps"
  );
  assert.equal(targetRow(back("nobody"), rows, listed.services), undefined);
});

const page = (alternative = false, managed = false) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  const services = alternative
    ? [
        service("audible-app", "Audible", "sign_in"),
        {
          ...service("audible", "Audible website", "web"),
          connecting: { part_of: "audible-app" },
        },
      ]
    : [{ ...service("example", "Example", "web"), owner: "example-worker" }];
  if (managed) {
    services.push(
      service("cloudflare", "Cloudflare", "mcp_client"),
      service("cloudflare-dns", "Cloudflare DNS", "key")
    );
  }
  const selected = () => {
    const id = container
      .querySelector('[role="tab"][aria-selected="true"]')
      ?.getAttribute("aria-controls");
    assert.ok(id !== undefined && id !== null);
    const panel = document.querySelector(`#${id}`);
    assert.ok(panel);
    return panel;
  };
  return {
    container,
    selected,
    show: (
      accounts: readonly Account[],
      active: boolean,
      id?: number,
      settled = true
    ) => {
      const { rows } = catalogue(
        { ...listed, accounts, services, unserved: [] },
        [],
        [],
        undefined,
        undefined,
        managed
          ? [
              {
                service: "cloudflare",
                guard: "ready",
                guard_glob: "mcp::cloudflare-*::*",
                mcp_client: "ready",
                accounts: ["home", "work"].map((label) => ({
                  by: "connect" as const,
                  label,
                  proof: "proved" as const,
                  proved_at: "2026-01-01T00:00:00.000Z",
                  server: `cloudflare-${label}`,
                  state: "connected" as const,
                })),
              },
            ]
          : []
      );
      act(() => {
        root.render(
          createElement(Services, {
            settled,
            active: new Set(
              active ? [alternative ? "audible" : "example"] : []
            ),
            services,
            panelContext:
              id === undefined ? undefined : request("example-worker", id),
            rows,
            render: (suite, start) =>
              createElement(
                "button",
                {
                  key: suite.id,
                  onClick: () => {
                    const way = suite.otherWays?.[0] ?? suite;
                    start(way, way.connect);
                  },
                },
                suite.name
              ),
            onStart: constVoid,
            renderMcp: (entry) =>
              createElement(
                "span",
                { key: entry.id },
                entry.name,
                " ",
                entry.row?.accounts.length
              ),
            renderStep: () => null,
          })
        );
      });
    },
    select: (label: string) => {
      const tab = [
        ...container.querySelectorAll<HTMLElement>('[role="tab"]'),
      ].find((el) => el.textContent.startsWith(label));
      assert.ok(tab);
      act(() => {
        tab.click();
      });
    },
  };
};

const broken: Account = {
  ...Struct.omit(keyAccount("example", "main"), [
    "key_unchecked",
    "identity_unknown",
  ]),
  status: "needs_sign_in",
};

test("MCP accounts share the sorted list and counts with suites", () => {
  const { show, container, select, selected } = page(false, true);
  show([broken], false);
  const names = () =>
    [...selected().querySelectorAll("li")].map((row) => row.textContent);
  assert.match(container.textContent, /1 of 2 connected, 1 needs attention\./u);
  assert.deepEqual(names(), ["Cloudflare 2", "Example"]);
  select("Connected");
  assert.deepEqual(names(), ["Cloudflare 2"]);
  select("Needs attention");
  assert.deepEqual(names(), ["Example"]);
  select("Available");
  assert.deepEqual(names(), []);
});

test("the order picked puts those first, by name within them, and is there when the page opens again", async () => {
  onTestFinished(() => {
    localStorage.clear();
  });
  const first = page(false, true);
  first.show([broken], false);
  const names = (view: ReturnType<typeof page>) =>
    [...view.selected().querySelectorAll("li")].map((row) => row.textContent);
  assert.deepEqual(names(first), ["Cloudflare 2", "Example"]);
  const picker = first.container.querySelector<HTMLElement>(
    '[aria-label="Sort services by"]'
  );
  assert.ok(picker);
  assert.match(picker.textContent, /^Name/u);
  await act(async () => {
    picker.click();
    await Promise.resolve();
  });
  const choice = [
    ...document.querySelectorAll<HTMLElement>('[role="option"]'),
  ].find((each) => each.textContent === "Needs attention first");
  assert.ok(choice);
  await act(async () => {
    choice.click();
    await Promise.resolve();
  });
  assert.deepEqual(names(first), ["Example", "Cloudflare 2"]);
  const again = page(false, true);
  again.show([broken], false);
  assert.deepEqual(names(again), ["Example", "Cloudflare 2"]);
});

test("a row stays where it is when its account changes, until the person picks another tab", () => {
  localStorage.setItem("connect.services-sort", "attention");
  onTestFinished(() => {
    localStorage.clear();
  });
  const { show, select, selected } = page(false, true);
  const names = () =>
    [...selected().querySelectorAll("li")].map((row) => row.textContent);
  show([broken], true);
  assert.deepEqual(names(), ["Example", "Cloudflare 2"]);
  show([{ ...broken, status: "connected" }], false);
  assert.deepEqual(names(), ["Example", "Cloudflare 2"]);
  select("Connected");
  select("All");
  assert.deepEqual(names(), ["Cloudflare 2", "Example"]);
});

test("while the lists are still arriving the kept order follows them, then it holds", () => {
  localStorage.setItem("connect.services-sort", "attention");
  onTestFinished(() => {
    localStorage.clear();
  });
  const { show, selected } = page(false, true);
  const names = () =>
    [...selected().querySelectorAll("li")].map((row) => row.textContent);
  const fine = { ...broken, status: "connected" } as const;
  show([fine], false, undefined, false);
  assert.deepEqual(names(), ["Cloudflare 2", "Example"]);
  show([broken], false);
  assert.deepEqual(names(), ["Example", "Cloudflare 2"]);
  show([fine], false);
  assert.deepEqual(names(), ["Example", "Cloudflare 2"]);
});

test("a kept order this page does not know lists by name", () => {
  onTestFinished(() => {
    localStorage.clear();
  });
  localStorage.setItem("connect.services-sort", "by colour");
  assert.equal(keptSort(), "name");
});

test("a workspace request reveals and focuses the service once, even after filtering", () => {
  const { show, container, select } = page();
  show([broken], false);
  select("Available");
  assert.match(container.textContent, /Nothing available to connect here/u);
  show([broken], false, 1);
  const row = container.querySelector("li");
  assert.ok(row);
  assert.equal(document.activeElement, row);
  const button = row.querySelector("button");
  assert.ok(button);
  button.focus();
  show([broken], false, 1);
  assert.equal(document.activeElement, button);
  show([broken], false, 2);
  assert.equal(document.activeElement, row);
});

test("a completed reconnect leaves Needs attention and its count together", () => {
  const { show, container, select, selected } = page();
  show([broken], false);
  select("Needs attention");
  const start = selected().querySelector("li button");
  assert.ok(start instanceof HTMLButtonElement);
  act(() => {
    start.click();
  });
  show([broken], true);
  assert.equal(selected().querySelectorAll("li").length, 1);
  show([{ ...broken, proof: "proved", status: "connected" }], false);
  assert.equal(selected().querySelectorAll("li").length, 0);
  assert.match(container.textContent, /Nothing needs you/u);
  const tabs = [...container.querySelectorAll('[role="tab"]')].map(
    (tab) => tab.textContent
  );
  assert.deepEqual(tabs, ["All", "Needs attention", "Connected1", "Available"]);
  select("Connected");
  assert.equal(selected().querySelectorAll("li").length, 1);
});

test.each(["inert", "aria-hidden"])(
  "a requested row waits until the workspace loses %s",
  async (attribute) => {
    const { show, container } = page();
    container.setAttribute(attribute, "true");
    show([broken], false, 1);
    const row = container.querySelector("li");
    assert.ok(row);
    assert.notEqual(document.activeElement, row);
    const { promise, resolve } = Promise.withResolvers<Event>();
    row.addEventListener("focus", resolve, { once: true });
    container.removeAttribute(attribute);
    await promise;
    assert.equal(document.activeElement, row);
  }
);

test("Available retains Audible while its website sign-in waits, then releases the row", () => {
  const { show, container, select } = page(true);
  show([], false);
  select("Available");
  const tab = container.querySelector('[role="tab"][aria-selected="true"]');
  assert.ok(tab);
  const panel = container.querySelector(
    `[id="${tab.getAttribute("aria-controls")}"]`
  );
  const start = panel?.querySelector("button");
  assert.ok(panel && start instanceof HTMLButtonElement);
  act(() => {
    start.click();
  });
  const pending = { ...broken, service: "audible", services: ["audible"] };
  show([pending], true);
  assert.equal(panel.textContent, "Audible");
  assert.equal(tab.textContent, "Available1");
  show([{ ...pending, proof: "proved", status: "connected" }], false);
  assert.match(panel.textContent, /Nothing available/u);
  assert.equal(tab.textContent, "Available");
});
