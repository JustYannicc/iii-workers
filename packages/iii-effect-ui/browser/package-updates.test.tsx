import type { Host, PageRegistration } from "@iii-dev/console-ui";
import { uiClasses } from "@iii-dev/console-ui/ui-classes";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { constVoid } from "effect/Function";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test } from "vitest";

import * as body from "../../../workers/package-updates/ui/page-body.tsx";
import page from "../../../workers/package-updates/ui/page.tsx";
import settings from "../../../workers/package-updates/ui/settings.tsx";
import { fakeConsole, fakeImports } from "../src/testing.ts";
import { EmptyState, PageHeader, PageShell } from "./console.tsx";

const worker = "package-updates";
const answer = (id: string) => {
  switch (id) {
    case "package-updates::connections": {
      return { needs: [] };
    }
    case "package-updates::settings-status": {
      return {
        entry: worker,
        operator: [],
        overrides: [],
        problem: null,
        readAt: 1,
      };
    }
    case "package-updates::status": {
      return {
        checkedAt: "2026-06-05T08:00:00Z",
        message: "Review required",
        packages: [
          { name: "example", current: "1.0", latest: "1.1", reason: "Pending" },
        ],
      };
    }
    default: {
      throw new Error(`Unexpected call: ${id}`);
    }
  }
};

/** A console, and what the scripts it runs register. The page's body is there once `arrived` is done. */
const consoleOf = (arrived: Deferred.Deferred<undefined>) => {
  const forms: Parameters<Host["configForms"]["register"]>[] = [];
  const pages: PageRegistration[] = [];
  const asked: string[] = [];
  const host: Host = {
    components: { EmptyState, PageHeader, PageShell },
    configForms: {
      register: (...args) => {
        forms.push(args);
        return constVoid;
      },
    },
    functionCalls: { register: () => constVoid },
    iii: fakeConsole(answer).iii,
    importModule: fakeImports(async (path) => {
      asked.push(path);
      await Effect.runPromise(Deferred.await(arrived));
      return body;
    }),
    pages: {
      register: (entry) => {
        pages.push(entry);
        return constVoid;
      },
    },
    path: "/",
    uiClasses,
    useTheme: () => "light",
  };
  return { asked, forms, host, pages };
};

test("Package Updates loads its page when somebody opens it, once for every pane, with one data-autofocus column in each", async () => {
  const arrived = Deferred.makeUnsafe<undefined>();
  const { asked, host, pages } = consoleOf(arrived);
  page(host);
  expect(asked).toEqual([]);
  const Page = pages[0]?.render;
  if (!Page) {
    throw new Error("Missing Package Updates page");
  }
  const panes = ["left", "right"].map((paneId) => {
    const pane = document.createElement("div");
    document.body.append(pane);
    const root = createRoot(pane);
    onTestFinished(() => {
      root.unmount();
      pane.remove();
    });
    root.render(<Page paneId={paneId} panelSide="left" tabId="test" />);
    return pane;
  });
  await expect
    .poll(() => panes.map((pane) => pane.querySelector("header")?.textContent))
    .toEqual(["Updates", "Updates"]);
  // Only where the attribute is: giving the keys to it is the console's (ade 1.18.1 on waits for it).
  const columns = () =>
    panes.map((pane) => pane.querySelectorAll("[data-autofocus]").length);
  expect(columns()).toEqual([0, 0]);
  Deferred.doneUnsafe(arrived, Effect.succeed(undefined));
  await expect
    .poll(() =>
      panes.map(({ textContent }) =>
        textContent.includes("example · 1.0 → 1.1")
      )
    )
    .toEqual([true, true]);
  expect(columns()).toEqual([1, 1]);
  expect(asked).toEqual(["package-updates/page-body.js"]);
});

for (const first of ["page", "settings"]) {
  test(`Package Updates registers one form with status and report when ${first} loads first`, async () => {
    const { forms, host, pages } = consoleOf(Deferred.makeUnsafe<undefined>());
    for (const setup of first === "page"
      ? [page, settings]
      : [settings, page]) {
      setup(host);
    }
    expect(pages.map((entry) => entry.configurationId)).toEqual([worker]);
    expect(forms.map(([id]) => id)).toEqual([worker]);
    const Form = forms[0]?.[1];
    if (!Form) {
      throw new Error("Missing Package Updates form");
    }
    const container = document.createElement("div");
    const root = createRoot(container);
    onTestFinished(() => {
      root.unmount();
    });
    root.render(
      <Form
        id={worker}
        schema={{ properties: {} }}
        value={{}}
        onChange={constVoid}
      />
    );
    await expect.poll(() => container.textContent).toContain("Running");
    await expect
      .poll(() => container.textContent)
      .toContain("example · 1.0 → 1.1");
    expect(container.textContent).toContain("Review required");
    // Package Updates has no editable settings.
    expect(
      container.querySelector("[data-settings-row], input, [data-field]")
    ).toBeNull();
  });
}
