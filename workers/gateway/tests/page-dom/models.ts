import assert from "node:assert/strict";

import type { PageRegistration } from "@iii-dev/console-ui";
import { uiClasses } from "@iii-dev/console-ui/ui-classes";
import { constVoid } from "effect/Function";
import type { fakeConsole } from "iii-effect-ui/testing";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, vi } from "vitest";

import manifest from "../../package.json" with { type: "json" };
import setup from "../../ui/page.tsx";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// A browser has it and happy-dom does not; the account buttons hand it their failures.
globalThis.reportError ??= (error) => {
  throw error;
};

/** The console's tab with the gateway's script loaded: each `open` is one visit to its page. */
export const modelsTab = (host: ReturnType<typeof fakeConsole>) => {
  const pages = new Map<string, PageRegistration>();
  setup({
    iii: host.iii,
    components: {},
    path: "gateway/page.js",
    uiClasses,
    useTheme: () => "light",
    configForms: { register: () => constVoid },
    functionCalls: { register: () => constVoid },
    pages: {
      register(page) {
        pages.set(page.id, page);
        return constVoid;
      },
    },
  });
  const page = pages.get(manifest.connections.limits_page.id);
  assert.ok(page);
  onTestFinished(() => {
    vi.useRealTimers();
  });
  return {
    open: async () => {
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      let open = true;
      const leave = () => {
        if (open) {
          open = false;
          act(() => {
            root.unmount();
          });
          container.remove();
        }
      };
      onTestFinished(leave);
      await act(async () => {
        root.render(
          createElement(page.render, { panelSide: "left", tabId: "one" })
        );
        await Promise.resolve();
      });
      return { container, leave };
    },
  };
};

export const renderModels = async (host: ReturnType<typeof fakeConsole>) => {
  const { container } = await modelsTab(host).open();
  return container;
};
