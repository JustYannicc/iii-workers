// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test } from "vitest";

import { OpenExitApp } from "../../ui/src/exit-route.tsx";
import { webBlock } from "../../ui/src/web-readiness.ts";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// web-sign-in.ts includes the settings id only when the worker reports a page.
const down = {
  ready: false,
  route: "home office",
  route_state: "down",
  why: "route_unavailable",
} as const;
const tailscale = { configuration_id: "tailscale-2", page: true } as const;

test("only a known, repairable exit route offers the app that keeps it", () => {
  assert.equal(webBlock(down, "ASVZ")?.exit, undefined);
  for (const state of [
    "starting",
    "unknown",
    "elsewhere",
    "no_tailscale",
    "browser_takes_no_proxy",
  ] as const) {
    assert.equal(
      webBlock({ ...down, route_state: state, tailscale }, "ASVZ")?.exit,
      undefined
    );
  }
  assert.equal(
    webBlock(
      {
        ready: false,
        why: "route_unavailable",
        route_state: "down",
        tailscale,
      },
      "ASVZ"
    )?.exit,
    undefined
  );
  for (const state of ["not_set_up", "down", "exit_offline"] as const) {
    const exit = webBlock(
      { ...down, route_state: state, tailscale },
      "ASVZ"
    )?.exit;
    assert.deepEqual(
      [exit?.app.name, exit?.route],
      ["Tailscale", "home office"]
    );
  }
});

test("the route button opens the named route, with a settings link on consoles without panels", () => {
  const exit = webBlock({ ...down, tailscale }, "ASVZ")?.exit;
  assert.ok(exit);
  const container = document.createElement("div");
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
  });
  const opened: unknown[] = [];
  const leaving = () => {
    opened.push("leaving");
  };
  act(() => {
    root.render(
      createElement(OpenExitApp, {
        exit,
        leaving,
        panels: {
          open: (request) => {
            opened.push(request);
          },
        },
      })
    );
  });
  const button = container.querySelector("button");
  assert.ok(button);
  assert.equal(button.textContent, "Open Tailscale");
  act(() => {
    button.click();
  });
  assert.deepEqual(opened, [
    "leaving",
    {
      pageId: "tailscale",
      context: { section: "egress-routes", route: "home office" },
    },
  ]);
  act(() => {
    root.render(
      createElement(OpenExitApp, { exit, leaving, panels: undefined })
    );
  });
  assert.equal(
    container.querySelector("a")?.getAttribute("href"),
    "#/configuration/workers/tailscale-2/egress/routes/home%20office/exit_nodes"
  );
});
