import type { Host, PageRegistration } from "@iii-dev/console-ui";
import { uiClasses } from "@iii-dev/console-ui/ui-classes";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test } from "vitest";
import { page, userEvent } from "vitest/browser";

import * as captureBody from "../../../workers/capture/ui/page-body.tsx";
import capture from "../../../workers/capture/ui/page.tsx";

import "../../../workers/capture/ui/styles.css";
import * as sampleServiceBody from "../../../workers/sample-service/ui/page-body.tsx";
import sample from "../../../workers/sample-service/ui/page.tsx";
import { PageScroll } from "../src/react.tsx";
import { fakeConsole, fakeImports } from "../src/testing.ts";
import { EmptyState, PageHeader, PageMain, PageShell } from "./console.tsx";

const rows = Array.from({ length: 48 }, (_, index) => ({
  id: String(index),
  name: `Example row ${index + 1}`,
  price: 100,
}));

const answer = (id: string) => {
  switch (id) {
    case "capture::recent": {
      return rows.map(({ id: key, name }) => ({
        audio: "",
        createdAt: 0,
        id: key,
        source: "mac",
        text: "Example preview",
        title: name,
        truncated: false,
      }));
    }
    case "sample-service::items::list": {
      return { items: rows, next_cursor: null };
    }
    default: {
      throw new Error(`Unexpected page call: ${id}`);
    }
  }
};

/** What the pages load once they are open, by the path the console serves each at. */
const bodies = new Map<string, object>([
  ["capture/page-body.js", captureBody],
  ["sample-service/page-body.js", sampleServiceBody],
]);

const unregister = () => {
  // The host belongs to one render and is discarded with it.
};

const workerPage = (setup: (host: Host) => void) => {
  const pages: PageRegistration[] = [];
  setup({
    components: { EmptyState, PageHeader, PageShell },
    configForms: { register: () => unregister },
    functionCalls: { register: () => unregister },
    iii: fakeConsole(answer).iii,
    importModule: fakeImports(
      async (path) => await Promise.resolve(bodies.get(path) ?? {})
    ),
    pages: {
      register: (entry) => {
        pages.push(entry);
        return unregister;
      },
    },
    path: "/",
    uiClasses,
    useTheme: () => "light",
  });
  const [entry] = pages;
  if (!entry || pages.length !== 1) {
    throw new Error("Expected one registered worker page");
  }
  const Page = entry.render;
  return <Page panelSide="left" tabId="test" />;
};

const examples = [
  {
    name: "PageScroll",
    render: () => (
      <PageShell>
        <PageMain>
          <PageScroll label="Rows">
            <ol>
              {rows.map(({ id, name }) => (
                <li key={id}>{name}</li>
              ))}
            </ol>
          </PageScroll>
        </PageMain>
      </PageShell>
    ),
  },
  { name: "capture", render: () => workerPage(capture) },
  { name: "sample-service", render: () => workerPage(sample) },
];

const mount = async (
  { name, render }: (typeof examples)[number],
  width: number
) => {
  await page.viewport(width, 420);
  const pane = document.createElement("div");
  pane.dataset.iiiUi = name;
  pane.style.cssText = "position: fixed; inset: 0; overflow: hidden";
  document.body.append(pane);
  const root = createRoot(pane);
  onTestFinished(() => {
    root.unmount();
    pane.remove();
  });
  root.render(render());
  // Wait for the worker's query to render, without an action that scrolls the row into view.
  await expect.poll(() => pane.querySelectorAll("li").length).toBe(rows.length);
  const column = pane.querySelector("main > [data-page-scroll]");
  const last = column?.querySelector("li:last-child");
  if (!(column instanceof HTMLElement && last instanceof HTMLElement)) {
    throw new TypeError("Expected PageScroll in PageMain and a final row");
  }
  expect(last.textContent).toContain(`Example row ${rows.length}`);
  expect(pane.clientWidth).toBe(width);
  expect(column.scrollTop).toBe(0);
  expect(last.getBoundingClientRect().top).toBeGreaterThan(
    column.getBoundingClientRect().bottom
  );
  return { column, last };
};

const inputs = {
  wheel: async (column: HTMLElement) => {
    await userEvent.wheel(column, { delta: { y: column.scrollHeight } });
  },
  End: async (column: HTMLElement) => {
    // The console focuses the marked element when it activates a pane.
    document.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    expect(document.activeElement).toBe(column);
    expect(column.scrollTop).toBe(0);
    await userEvent.keyboard("{End}");
  },
};

for (const example of examples) {
  for (const width of [1440, 390]) {
    for (const [input, scroll] of Object.entries(inputs)) {
      test(`${example.name} at ${width}px reaches the last row by ${input}`, async () => {
        const { column, last } = await mount(example, width);
        await scroll(column);
        await expect
          .poll(
            () => column.scrollHeight - column.clientHeight - column.scrollTop
          )
          .toBeLessThanOrEqual(1);
        expect(column.scrollTop).toBeGreaterThan(0);
        const box = column.getBoundingClientRect();
        const row = last.getBoundingClientRect();
        expect(row.height).toBeGreaterThan(0);
        expect(row.width).toBeGreaterThan(0);
        expect(row.top).toBeGreaterThanOrEqual(box.top);
        expect(row.bottom).toBeLessThanOrEqual(
          Math.min(box.bottom, window.innerHeight)
        );
        expect(
          last.contains(
            document.elementFromPoint(
              row.left + row.width / 2,
              row.top + row.height / 2
            )
          )
        ).toBe(true);
      });
    }
  }
}
