// @vitest-environment happy-dom
// connect's script as the console runs it on every visit (ui/page.tsx): the two pages it registers,
// drawn from the one file they share, and the sign-in's tab that comes back to the console.
import assert from "node:assert/strict";

import type {
  Host,
  PageHeaderProps,
  PageRegistration,
  PageShellProps,
  PanelOpenRequest,
} from "@iii-dev/console-ui";
import { uiClasses } from "@iii-dev/console-ui/ui-classes";
import { constVoid } from "effect/Function";
import { fakeConsole, fakeImports } from "iii-effect-ui/testing";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test } from "vitest";

import setup from "../../ui/page.tsx";
import type { WhichPage } from "../../ui/src/connect-page.tsx";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

/** The console with connect's script run in it: what it registered, loaded and opened. */
const consoleWithConnect = () => {
  const pages: PageRegistration[] = [];
  const loaded: string[] = [];
  const opened: PanelOpenRequest[] = [];
  const host: Host = {
    components: {
      EmptyState: () => null,
      PageHeader: ({ title }: PageHeaderProps) =>
        createElement("h1", null, title),
      PageShell: ({ children }: PageShellProps) =>
        createElement("div", null, children),
    },
    configForms: { register: () => constVoid },
    functionCalls: { register: () => constVoid },
    iii: fakeConsole(() => null).iii,
    importModule: fakeImports(async (path) => {
      loaded.push(path);
      return await Promise.resolve({
        default: ({ which }: WhichPage) => createElement("main", null, which),
      });
    }),
    pages: {
      register: (page) => {
        pages.push(page);
        return constVoid;
      },
    },
    panels: {
      open: (request) => {
        opened.push(request);
      },
    },
    path: "connect/page.js",
    uiClasses,
    useTheme: () => "light",
  };
  setup(host);
  return { loaded, opened, pages };
};

const drawn = async (page: PageRegistration) => {
  const pane = document.createElement("div");
  const root = createRoot(pane);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
  });
  await act(async () => {
    root.render(
      createElement(page.render, { panelSide: "left", tabId: page.id })
    );
    await Promise.resolve();
  });
  return pane.textContent;
};

test("both pages are registered, and each draws its own from the file they share", async () => {
  const { loaded, opened, pages } = consoleWithConnect();
  assert.deepEqual(
    pages.map(({ configurationId, id, title }) => ({
      configurationId,
      id,
      title,
    })),
    [
      {
        configurationId: "connect",
        id: "connect-accounts",
        title: "Connections",
      },
      {
        configurationId: undefined,
        id: "connect-coding-agents",
        title: "Coding agents",
      },
    ]
  );
  // Nothing is loaded, and no page opens by itself, before somebody opens one.
  assert.deepEqual({ loaded, opened }, { loaded: [], opened: [] });
  const [connections, agents] = pages;
  assert.ok(connections && agents);
  assert.equal(await drawn(connections), "connections");
  assert.equal(await drawn(agents), "agents");
  assert.deepEqual([...new Set(loaded)], ["connect/page-body.js"]);
});

test("a sign-in's tab that came back opens Connections at its service, once", () => {
  const attempt = "0f2b6a1e-1111-4222-8333-444455556666";
  window.location.hash = `#/connect-accounts/todoist/${attempt}`;
  onTestFinished(() => {
    window.location.hash = "";
  });
  assert.deepEqual(consoleWithConnect().opened, [
    { context: { attempt, service: "todoist" }, pageId: "connect-accounts" },
  ]);
  assert.equal(window.location.hash, "#/");
  assert.deepEqual(consoleWithConnect().opened, []);
});
