// A linked setting is shown by scrolling the form's own column. The frame around it is the console's
// pane: it clips, and nothing a person does would scroll it back.
import { expect, onTestFinished, test } from "vitest";
import { cdp, page } from "vitest/browser";

import { bring } from "../src/react.tsx";
import { mountSettings } from "./settings.tsx";

const names = Array.from({ length: 30 }, (_, index) => `field${index}`);

const FORM = {
  schema: {
    "x-sections": [
      { title: "General", fields: names.slice(0, 15) },
      { title: "Advanced", fields: names.slice(15) },
    ],
    properties: Object.fromEntries(
      names.map((name) => [name, { type: "boolean" }])
    ),
  },
  value: Object.fromEntries(names.map((name) => [name, false])),
};

const box = (parent: HTMLElement, tag: string, style: string) => {
  const element = document.createElement(tag);
  element.style.cssText = style;
  parent.append(element);
  return element;
};

/** The console's boxes around a form: the pane with its tabs, the clipping surface, the column. */
const mount = async () => {
  await page.viewport(800, 600);
  const pane = box(
    document.body,
    "div",
    "position: relative; display: flex; flex-direction: column; height: 500px; overflow: hidden"
  );
  const tabs = box(pane, "nav", "flex: none; height: 40px");
  const surface = box(
    pane,
    "div",
    "display: flex; flex: 1; flex-direction: column; min-height: 0; overflow: hidden"
  );
  const column = box(
    surface,
    "div",
    "flex: 1; min-height: 0; overflow-y: auto; line-height: 60px"
  );
  const header = box(
    column,
    "header",
    "position: sticky; top: 0; height: 50px; background: white"
  );
  const container = box(column, "div", "");
  onTestFinished(() => {
    pane.remove();
  });
  return {
    column,
    container,
    header,
    pane,
    render: mountSettings(container, FORM),
    surface,
    tabs,
  };
};

const linked = (container: HTMLElement, name: string) => {
  const target = container.querySelector(`[data-field="${name}"]`);
  if (target === null) {
    throw new Error(`Missing the control of ${name}`);
  }
  return target;
};

const middle = (element: Element) => {
  const { bottom, top } = element.getBoundingClientRect();
  return (top + bottom) / 2;
};

for (const name of ["field0", "field7", "field12", "field20", "field29"]) {
  test(`a link to ${name} scrolls the form's column and leaves the console's frame`, async () => {
    const { column, container, header, pane, render, surface, tabs } =
      await mount();
    const before = tabs.getBoundingClientRect().top;
    render([name]);
    const target = linked(container, name);
    expect(document.activeElement).toBe(target);
    expect(target.closest("details")?.open).toBe(true);
    // The frame has somewhere to go: a scroll of every box around the setting would move it.
    expect(pane.scrollHeight).toBeGreaterThan(pane.clientHeight);
    expect([pane.scrollTop, surface.scrollTop]).toEqual([0, 0]);
    expect(tabs.getBoundingClientRect().top).toBe(before);
    const at = target.getBoundingClientRect();
    expect(at.top).toBeGreaterThanOrEqual(
      header.getBoundingClientRect().bottom
    );
    expect(at.bottom).toBeLessThanOrEqual(
      column.getBoundingClientRect().bottom
    );
    const end = column.scrollHeight - column.clientHeight;
    const atAnEnd = column.scrollTop <= 0 || column.scrollTop >= end - 1;
    expect(atAnEnd || Math.abs(middle(target) - middle(column)) <= 1).toBe(
      true
    );
  });
}

const motion = async (value: "no-preference" | "reduce") => {
  await cdp().send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value }],
  });
};

test("a column that animates its scrolling jumps for a person who asked for less motion", async () => {
  onTestFinished(async () => {
    await motion("no-preference");
  });
  const { column, container, render } = await mount();
  column.style.scrollBehavior = "smooth";
  const away = () =>
    Math.abs(middle(linked(container, "field7")) - middle(column));
  await motion("no-preference");
  render(["field7"]);
  expect(away()).toBeGreaterThan(1);
  await expect.poll(away).toBeLessThanOrEqual(1);
  column.scrollTo({ behavior: "instant", top: 0 });
  await motion("reduce");
  render(["field7"], "second");
  expect(away()).toBeLessThanOrEqual(1);
});

test("a place comes to the column's top, or its middle, clear of the header the column names", async () => {
  const { column, container, header, pane } = await mount();
  column.style.scrollPaddingTop = "50px";
  // A box that could scroll but holds everything it has is not the one to scroll.
  const roomy = box(container, "div", "overflow-y: auto");
  box(roomy, "div", "height: 900px");
  const row = box(roomy, "div", "height: 100px");
  const tall = box(roomy, "div", "height: 800px");
  const under = () => header.getBoundingClientRect().bottom;
  bring(row, "start");
  expect(row.getBoundingClientRect().top).toBe(under());
  bring(row, "center");
  expect(row.getBoundingClientRect().top - under()).toBe(
    column.getBoundingClientRect().bottom - row.getBoundingClientRect().bottom
  );
  bring(tall, "center");
  expect(tall.getBoundingClientRect().top).toBe(under());
  expect([roomy.scrollTop, pane.scrollTop]).toEqual([0, 0]);
});
