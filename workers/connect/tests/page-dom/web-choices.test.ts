// @vitest-environment happy-dom
import assert from "node:assert/strict";

import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { ConsolePage } from "iii-effect-ui/react";
import { fakeConsole } from "iii-effect-ui/testing";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test } from "vitest";

import { webSignInOf } from "../../ui/src/sign-in-tab.ts";
import { webReadiness } from "../../ui/src/state.ts";
import { suitesOf } from "../../ui/src/suites.ts";
import { useWebChoices, WebChoices } from "../../ui/src/web-choices.tsx";
import { withReadiness } from "../service-answers.ts";
import { audible } from "./logo-services.ts";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const first = "https://shop.example.com";
const other = "https://shop.example.org";
const defaultChoice = (home?: string) =>
  home === undefined ? {} : { default_home: home };
const draw = async (homes: string[], defaultHome?: string) => {
  let ready = false;
  const client = fakeConsole(
    withReadiness((id) => {
      switch (id) {
        case "connect::services::list": {
          return { services: audible };
        }
        case "connect::accounts::list": {
          return { accounts: [] };
        }
        case "connect::clients::list": {
          return { clients: [] };
        }
        case "connect::accounts::web-can-sign-in": {
          const answer = {
            ready,
            ...defaultChoice(defaultHome),
            homes,
            apps: [
              { account: "work" },
              { account: "home", website: "personal" },
            ],
          };
          return ready ? answer : { ...answer, why: "browser_unavailable" };
        }
        default: {
          return assert.fail(id);
        }
      }
    })
  );
  const registry = client.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  registry.mount(webReadiness);
  const read = async () => {
    const sites = await Effect.runPromise(
      AtomRegistry.getResult(registry, webReadiness, { suspendOnWaiting: true })
    );
    const [row] = suitesOf(audible, [], [], sites);
    return row;
  };
  const initial = await read();
  const blocked = initial?.otherWays?.[0];
  assert.ok(blocked?.cannotStart);
  assert.equal(blocked.webOptions, undefined);
  ready = true;
  registry.refresh(webReadiness);
  const row = await read();
  const web = row?.otherWays?.[0];
  assert.ok(web);
  const suite = web;
  const requests: unknown[] = [];
  const Choices = () => {
    const choices = useWebChoices(suite);
    return createElement(WebChoices, {
      suite,
      choices,
      waiting: false,
      start: (target, action) => {
        requests.push(webSignInOf(target, choices.choose(action)));
      },
    });
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  await act(async () => {
    root.render(
      createElement(ConsolePage, {
        host: client,
        children: createElement(Choices),
      })
    );
    await Promise.resolve();
  });
  return { container, requests };
};

test("the website row offers only registered homes and keeps the selected app account", async () => {
  const { container, requests } = await draw([first, other]);
  const trigger = container.querySelector<HTMLElement>('[role="combobox"]');
  assert.ok(trigger, container.innerHTML);
  await act(async () => {
    trigger.click();
    await Promise.resolve();
  });
  const options = [
    ...document.querySelectorAll<HTMLElement>('[role="option"]'),
  ];
  assert.deepEqual(
    options.map((option) => option.textContent),
    [first, other]
  );
  const [, second] = options;
  assert.ok(second);
  await act(async () => {
    second.click();
    await Promise.resolve();
  });
  const button = [...container.querySelectorAll("button")].find((item) =>
    item.textContent.includes("for work")
  );
  assert.ok(button);
  act(() => {
    button.click();
  });
  assert.deepEqual(requests, [
    { service: "audible", app_account: "work", origin: other },
  ]);
  assert.match(container.textContent, /home uses website account personal/u);
});

test("a single home has no website picker", async () => {
  const { container } = await draw([first]);
  assert.match(container.textContent, /for work/u);
  assert.equal(container.querySelector('[role="combobox"]'), null);
});

test("a website with no provider is shown as the default and sends no origin", async () => {
  const { container, requests } = await draw([other], first);
  const trigger = container.querySelector('[role="combobox"]');
  assert.equal(
    trigger?.querySelector('[data-slot="select-value"]')?.textContent,
    first
  );
  const button = [...container.querySelectorAll("button")].find((item) =>
    item.textContent.includes("for work")
  );
  assert.ok(button);
  act(() => {
    button.click();
  });
  assert.deepEqual(requests, [{ service: "audible", app_account: "work" }]);
});
