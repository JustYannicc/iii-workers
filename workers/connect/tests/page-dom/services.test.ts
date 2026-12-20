// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { constVoid } from "effect/Function";
import * as Struct from "effect/Struct";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test } from "vitest";

import { catalogue } from "../../ui/src/service-list.ts";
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

const page = () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  const services = [
    { ...service("example", "Example", "web"), owner: "example-worker" },
  ];
  return {
    container,
    show: (accounts: readonly Account[], active: boolean, id?: number) => {
      const { rows } = catalogue(
        { ...listed, accounts, services },
        [],
        [],
        undefined
      );
      act(() => {
        root.render(
          createElement(Services, {
            active: new Set(active ? ["example"] : []),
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
                    start(suite, suite.connect);
                  },
                },
                suite.name
              ),
            onStart: constVoid,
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
  const { show, container, select } = page();
  show([broken], false);
  select("Needs attention");
  const selected = () => {
    const id = container
      .querySelector('[role="tab"][aria-selected="true"]')
      ?.getAttribute("aria-controls");
    assert.ok(id !== undefined && id !== null);
    const panel = document.querySelector(`#${id}`);
    assert.ok(panel);
    return panel;
  };
  const start = selected().querySelector("li button");
  assert.ok(start instanceof HTMLButtonElement);
  act(() => {
    start.click();
  });
  show([broken], true);
  assert.equal(selected().querySelectorAll("li").length, 1);
  show([{ ...broken, status: "connected" }], false);
  assert.equal(selected().querySelectorAll("li").length, 0);
  assert.match(container.textContent, /Nothing needs you/u);
  const tabs = [...container.querySelectorAll('[role="tab"]')].map(
    (tab) => tab.textContent
  );
  assert.deepEqual(tabs, ["All", "Needs attention", "Connected1", "Available"]);
  select("Connected");
  assert.equal(selected().querySelectorAll("li").length, 1);
});

test("a reused workspace pane focuses the requested row when the console enables it", async () => {
  const { show, container } = page();
  container.setAttribute("inert", "");
  show([broken], false, 1);
  const row = container.querySelector("li");
  assert.ok(row);
  assert.notEqual(document.activeElement, row);
  const { promise, resolve } = Promise.withResolvers<Event>();
  row.addEventListener("focus", resolve, { once: true });
  container.removeAttribute("inert");
  await promise;
  assert.equal(document.activeElement, row);
});
