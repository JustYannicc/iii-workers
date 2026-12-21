import assert from "node:assert/strict";

import type { PageRegistration } from "@iii-dev/console-ui";
import { uiClasses } from "@iii-dev/console-ui/ui-classes";
import { constVoid } from "effect/Function";
import type { fakeConsole } from "iii-effect-ui/testing";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, vi } from "vitest";

import setup from "../../ui/page.tsx";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

export const renderModels = async (host: ReturnType<typeof fakeConsole>) => {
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
  const page = pages.get("gateway-models");
  assert.ok(page);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
  });
  await act(async () => {
    root.render(
      createElement(page.render, { panelSide: "left", tabId: "one" })
    );
    await Promise.resolve();
  });
  return container;
};
