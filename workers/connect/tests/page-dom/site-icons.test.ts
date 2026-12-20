// @vitest-environment happy-dom
import assert from "node:assert/strict";

import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { ConsolePage } from "iii-effect-ui/react";
import { fakeConsole } from "iii-effect-ui/testing";
import { act, createElement, Fragment } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test } from "vitest";

import { AppConnection } from "../../ui/src/app-connection.tsx";
import { ConnectionLogo } from "../../ui/src/connection-logo.tsx";
import { iconSources, siteIcons } from "../../ui/src/state.ts";
import { SuiteLogo } from "../../ui/src/suite-logo.tsx";
import { signInsOf } from "../../ui/src/suites.ts";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const src = `data:image/png;base64,${png}`;

test("registration and the later icon save each refresh the page's icon map", async () => {
  const icons: { service: string; png_base64: string }[] = [];
  const console = fakeConsole((id, input) => {
    assert.equal(id, "connect::site-icons::list");
    assert.deepEqual(input, {});
    return { icons: [...icons] };
  });
  const registry = console.registry();
  const release = registry.mount(iconSources);
  onTestFinished(release);
  const read = async () => {
    await Effect.runPromise(
      AtomRegistry.getResult(registry, siteIcons, { suspendOnWaiting: true })
    );
    return registry.get(iconSources);
  };
  const before = await read();
  assert.equal(before.size, 0);
  await console.fire("connect::services::register");
  const registered = await read();
  assert.equal(registered.size, 0);
  icons.push({ service: "bulletin", png_base64: png });
  await console.fire("connect::site-icons::on-changed");
  const ready = await read();
  assert.equal(ready.get("bulletin"), src);
  assert.equal(console.calls.length, 3);
});

test("declared and bundled marks precede a site PNG, then initials", async () => {
  const console = fakeConsole(() => ({
    icons: ["bulletin", "gmail"].map((service) => ({
      service,
      png_base64: png,
    })),
  }));
  const container = document.createElement("div");
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
  });
  act(() => {
    const children = createElement(
      Fragment,
      null,
      createElement(ConnectionLogo, {
        declared: "cloudflare",
        service: "bulletin",
      }),
      createElement(ConnectionLogo, { service: "gmail" }),
      createElement(AppConnection, {
        app: { worker: "bulletin", needs: ["account"] },
      }),
      createElement(ConnectionLogo, { service: "other" })
    );
    root.render(createElement(ConsolePage, { host: console, children }));
  });
  await act(async () => {
    await console.fire("connect::site-icons::on-changed");
  });
  const [declared, bundled, downloaded, letters] = [...container.children];
  assert.equal(declared?.querySelector("title")?.textContent, "Cloudflare");
  assert.equal(bundled?.querySelector("title")?.textContent, "Gmail");
  const image = downloaded?.querySelector("img");
  assert.ok(image);
  assert.equal(image.getAttribute("src"), src);
  assert.ok(letters?.querySelector("text"));
  act(() => {
    image.dispatchEvent(new Event("error"));
  });
  assert.equal(container.querySelector("img"), null);
  assert.ok(container.children[2]?.querySelector("text"));
});

test("a suite uses its owner's sign-in service even when another worker sorts first", async () => {
  const entry = {
    accounts: [],
    suite: "news",
    suite_name: "News",
    takes: "sign_in" as const,
    sign_in_url: "https://example.org/connect/start?service=bulletin",
  };
  const [suite] = signInsOf(
    [
      { ...entry, id: "articles", name: "Articles", owner: "other" },
      { ...entry, id: "bulletin", name: "Bulletin", owner: "news" },
    ],
    []
  );
  assert.ok(suite);
  assert.equal(suite.services[0]?.id, "articles");
  const console = fakeConsole(() => ({
    icons: [
      { service: "articles", png_base64: "YWJj" },
      { service: "bulletin", png_base64: png },
    ],
  }));
  const container = document.createElement("div");
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
  });
  act(() => {
    root.render(
      createElement(ConsolePage, {
        host: console,
        children: createElement(SuiteLogo, { suite }),
      })
    );
  });
  await act(async () => {
    await console.fire("connect::site-icons::on-changed");
  });
  assert.equal(container.querySelector("img")?.getAttribute("src"), src);
});
