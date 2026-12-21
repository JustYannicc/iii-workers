import type { Host, PageRegistration } from "@iii-dev/console-ui";
import { uiClasses } from "@iii-dev/console-ui/ui-classes";
import { constVoid } from "effect/Function";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test } from "vitest";

import page from "../../../workers/package-updates/ui/page.tsx";
import settings from "../../../workers/package-updates/ui/settings.tsx";
import { fakeConsole } from "../src/testing.ts";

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

for (const first of ["page", "settings"]) {
  test(`Package Updates registers one form with status and report when ${first} loads first`, async () => {
    const forms: Parameters<Host["configForms"]["register"]>[] = [];
    const pages: PageRegistration[] = [];
    const host: Host = {
      components: {},
      configForms: {
        register: (...args) => {
          forms.push(args);
          return constVoid;
        },
      },
      functionCalls: { register: () => constVoid },
      iii: fakeConsole(answer).iii,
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
