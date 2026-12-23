// @vitest-environment happy-dom
import assert from "node:assert/strict";

import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { ConsolePage } from "iii-effect-ui/react";
import { fakeConsole } from "iii-effect-ui/testing";
import { act, createElement, Fragment } from "react";
import { createRoot } from "react-dom/client";
import { ICONS } from "service-logos";
import { onTestFinished, test, vi } from "vitest";

import { listSiteIcons } from "../../src/contracts.ts";
import { AppConnection } from "../../ui/src/app-connection.tsx";
import { ConnectionLogo } from "../../ui/src/connection-logo.tsx";
import { McpAccountsCard } from "../../ui/src/mcp-accounts-view.tsx";
import { iconSources, siteIcons } from "../../ui/src/state.ts";
import { SuiteLogo } from "../../ui/src/suite-logo.tsx";
import { signInsOf } from "../../ui/src/suites.ts";
import { DescriptionRemoval, UnservedRow } from "../../ui/src/unserved.tsx";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const src = `data:image/png;base64,${png}`;

const confirm = async () => await Promise.resolve(false);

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
  // A second change within a second is read when that second is over.
  await vi.waitFor(
    () => {
      assert.equal(registry.get(iconSources).get("bulletin"), src);
    },
    { timeout: 5000 }
  );
  assert.equal(console.calls.length, 3);
});

test("declared and bundled marks precede a site PNG, then a plug, never initials", async () => {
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
  const [declared, bundled, downloaded, waiting] = [...container.children];
  assert.equal(declared?.querySelector("title")?.textContent, "Cloudflare");
  assert.equal(bundled?.querySelector("title")?.textContent, "Gmail");
  const image = downloaded?.querySelector("img");
  assert.ok(image);
  assert.equal(image.getAttribute("src"), src);
  const plug = ICONS["own-service"].path;
  assert.equal(waiting?.querySelector("path")?.getAttribute("d"), plug);
  act(() => {
    image.dispatchEvent(new Event("error"));
  });
  assert.equal(container.querySelector("img"), null);
  assert.equal(
    container.children[2]?.querySelector("path")?.getAttribute("d"),
    plug
  );
  assert.equal(container.querySelector("text"), null);
});

test("an MCP server's row and an inactive listing wear their site icon too", async () => {
  const console = fakeConsole((id) =>
    id === listSiteIcons.id
      ? { icons: [{ service: "bulletin", png_base64: png }] }
      : {}
  );
  const container = document.createElement("div");
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
  });
  const row = {
    id: "bulletin",
    name: "Bulletin",
    suite: "bulletin",
    suite_name: "Bulletin",
  };
  act(() => {
    root.render(
      createElement(ConsolePage, {
        host: console,
        children: createElement(
          Fragment,
          null,
          createElement(McpAccountsCard, {
            confirm,
            openTab: () => assert.fail("no sign-in starts here"),
            row: undefined,
            service: row,
          }),
          createElement(DescriptionRemoval, {
            confirm,
            children: createElement(UnservedRow, { row }),
          })
        ),
      })
    );
  });
  await act(async () => {
    await console.fire("connect::site-icons::on-changed");
  });
  await vi.waitFor(() => {
    assert.deepEqual(
      [...container.querySelectorAll("img")].map((image) =>
        image.getAttribute("src")
      ),
      [src, src]
    );
  });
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
  await vi.waitFor(() => {
    assert.equal(container.querySelector("img")?.getAttribute("src"), src);
  });
});
