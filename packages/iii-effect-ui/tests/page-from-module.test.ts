// @vitest-environment happy-dom
// From JustYannicc/workers 44c09afe6a, ade/web/src/lib/console-ui-page-from-module.test.tsx
// (Apache-2.0), on components drawn here: the shell while the body is on its way, what a failed load
// offers, and one load for all panes.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

import type {
  EmptyStateProps,
  Host,
  PageHeaderProps,
  PageShellProps,
} from "@iii-dev/console-ui";
import { uiClasses } from "@iii-dev/console-ui/ui-classes";
import { constVoid } from "effect/Function";
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { onTestFinished, test, vi } from "vitest";

import { pageFromModule } from "../src/page-from-module.ts";
import type { PageBodyProps, PageModule } from "../src/page-from-module.ts";
import { fakeConsole, fakeImports } from "../src/testing.ts";

declare global {
  // React's switch for act() outside a test library.
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const components = {
  EmptyState: ({ actions = [], description, title }: EmptyStateProps) =>
    h(
      "p",
      null,
      title,
      description,
      ...actions.map(({ label, onClick }) =>
        h("button", { key: label, onClick, type: "button" }, label)
      )
    ),
  PageHeader: ({ onClose, title }: PageHeaderProps) =>
    h(
      "header",
      null,
      h("h1", null, title),
      h("button", { onClick: onClose, type: "button" }, "close panel")
    ),
  PageShell: ({ children, ...rest }: PageShellProps) =>
    h("div", rest, children),
};

const Rows = ({ host, workingDir }: PageBodyProps) =>
  h("main", { "data-autofocus": "" }, `rows in ${workingDir} on ${host.path}`);
const body = { default: Rows };

/** A page over a console that answers each load of its body with the next of `answers`, then the last. */
const setup = (...answers: readonly (() => Promise<PageModule>)[]) => {
  const asked: string[] = [];
  const host: Host = {
    components,
    configForms: { register: () => constVoid },
    functionCalls: { register: () => constVoid },
    iii: fakeConsole(() => null).iii,
    pages: { register: () => constVoid },
    path: "demo/page.js",
    uiClasses,
    useTheme: () => "light",
  };
  if (answers.length > 0) {
    host.importModule = fakeImports(async (path) => {
      const answer = answers[Math.min(asked.length, answers.length - 1)];
      asked.push(path);
      return (await answer?.()) ?? {};
    });
  }
  return {
    Page: pageFromModule(host, "demo/page-body.js", {
      className: "demo-shell",
      title: "Demo",
    }),
    asked,
  };
};

const loads = async () => await Promise.resolve(body);
const fails = async () => await Promise.reject(new Error("503"));
const never = async () => await Promise.withResolvers<PageModule>().promise;

const open = (Page: ReturnType<typeof setup>["Page"]) => {
  const pane = document.createElement("div");
  document.body.append(pane);
  const root = createRoot(pane);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    pane.remove();
  });
  return {
    pane,
    press: async (name: string) => {
      const button = [...pane.querySelectorAll("button")].find(
        ({ textContent }) => textContent === name
      );
      assert.ok(button, `no button ${name}: ${pane.textContent}`);
      await act(async () => {
        button.click();
        await Promise.resolve();
      });
    },
    show: async (
      props: { workingDir?: string; onRequestClose?: () => void } = {}
    ) => {
      await act(async () => {
        root.render(h(Page, { panelSide: "left", tabId: "tab", ...props }));
        await Promise.resolve();
      });
    },
  };
};

test("asks for nothing until the page opens, and once for all its panes", async () => {
  const { Page, asked } = setup(loads);
  assert.deepEqual(asked, []);
  const first = open(Page);
  const second = open(Page);
  await first.show({ workingDir: "/a" });
  await second.show({ workingDir: "/b" });
  assert.deepEqual(asked, ["demo/page-body.js"]);
  assert.equal(first.pane.textContent, "rows in /a on demo/page.js");
  assert.equal(second.pane.textContent, "rows in /b on demo/page.js");
});

test("hands later props to the page without mounting it again", async () => {
  const { pane, show } = open(setup(loads).Page);
  await show({ workingDir: "/a" });
  const main = pane.querySelector("main");
  await show({ workingDir: "/b" });
  assert.equal(main?.textContent, "rows in /b on demo/page.js");
  assert.equal(pane.querySelector("main"), main);
});

test("shows a loaded page in its first render", async () => {
  const { Page } = setup(loads);
  await open(Page).show();
  const markup = renderToStaticMarkup(
    h(Page, { panelSide: "left", tabId: "tab" })
  );
  assert.match(markup, /^<main/u);
});

test("has its header, its class and a working close button while the body is on its way, and no data-autofocus of its own", async () => {
  let closed = 0;
  const { pane, press, show } = open(setup(never).Page);
  await show({
    onRequestClose: () => {
      closed += 1;
    },
  });
  assert.equal(pane.querySelector("h1")?.textContent, "Demo");
  const shell = pane.querySelector('[aria-busy="true"]');
  assert.equal(shell?.className, "demo-shell");
  assert.equal(pane.querySelector('[role="alert"]'), null);
  // Only the attribute: that the console then waits for the body's is the console's (ade 1.18.1 on).
  assert.equal(pane.querySelector("[data-autofocus]"), null);
  await press("close panel");
  assert.equal(closed, 1);
});

test("says that loading failed, and a new try helps every pane", async () => {
  const { Page, asked } = setup(fails, loads);
  const first = open(Page);
  await first.show();
  assert.match(
    first.pane.querySelector('[role="alert"]')?.textContent ?? "",
    /Demo could not be loaded/u
  );
  assert.equal(first.pane.querySelector("h1")?.textContent, "Demo");
  await first.press("Try again");
  const second = open(Page);
  await second.show();
  assert.equal(asked.length, 2);
  assert.ok(first.pane.querySelector("main"));
  assert.ok(second.pane.querySelector("main"));
});

test("offers a reload once a new try failed too, and only while the console answers", async () => {
  const server = createServer((_request, response) => {
    // The page of a test is on no origin of its own.
    response.setHeader("access-control-allow-origin", "*");
    response.end("the console");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(() => {
    server.close();
  });
  const address = server.address();
  assert.ok(address instanceof Object);
  const base = document.createElement("base");
  document.head.append(base);
  onTestFinished(() => {
    base.remove();
  });
  const reload = vi.spyOn(window.location, "reload");
  const warned = vi.spyOn(console, "warn");
  const { pane, press, show } = open(setup(fails).Page);
  await show();
  assert.doesNotMatch(pane.textContent, /Reload the tab/u);
  await press("Try again");

  // Port 1 answers nobody: the console is down.
  base.href = "http://127.0.0.1:1/";
  await press("Reload the tab");
  await vi.waitFor(() => {
    assert.equal(warned.mock.calls.length, 1);
  });
  assert.equal(reload.mock.calls.length, 0);
  base.href = `http://127.0.0.1:${address.port}/`;
  await press("Reload the tab");
  await vi.waitFor(() => {
    assert.equal(reload.mock.calls.length, 1);
  });
});

test("counts a module without a default export as failed", async () => {
  const { pane, show } = open(
    setup(async () => await Promise.resolve({})).Page
  );
  await show();
  assert.match(pane.textContent, /Demo could not be loaded/u);
});

test("names a console that cannot load modules", async () => {
  const { pane, show } = open(setup().Page);
  await show();
  assert.match(pane.textContent, /Demo needs a newer ADE/u);
  assert.doesNotMatch(pane.textContent, /Try again/u);
});
