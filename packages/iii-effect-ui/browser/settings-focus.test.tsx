import { expect, onTestFinished, test } from "vitest";

import { mountSettings } from "./settings.tsx";

const FORM = {
  schema: {
    "x-sections": [
      { title: "General", fields: ["name", "items.0", "model"] },
      { title: "Advanced", fields: ["items", "other"] },
    ],
    properties: {
      name: { type: "string" },
      "items.0": { type: "string" },
      items: {
        type: "array",
        items: { type: "string", enum: ["a", "b"] },
      },
      other: { type: "array", items: { type: "string" } },
      model: { type: "string", "x-chat-model-empty": "Default" },
      optional: { type: "string" },
      fixed: { type: "string", readOnly: true },
    },
  },
  value: {
    name: "A",
    "items.0": "B",
    items: ["a"],
    other: [],
    model: "",
    fixed: "C",
  },
};

const mount = () => {
  const container = document.createElement("div");
  document.body.append(container);
  onTestFinished(() => {
    container.remove();
  });
  return { container, render: mountSettings(container, FORM) };
};

test("opens only the linked branch and distinguishes a literal dot from an array index", () => {
  const { container, render } = mount();
  render(["items", "0"]);
  const select = container.querySelector('button[data-field="items.0"]');
  expect(document.activeElement).toBe(select);
  expect(container.querySelectorAll("details[open]")).toHaveLength(3);
  expect(container.querySelectorAll("details:not([open])")).toHaveLength(2);
  render(["items.0"]);
  expect(document.activeElement).toBe(
    container.querySelector('input[data-field="items.0"]')
  );
});

test("one focus per entry and path, scoped to the registered form", () => {
  const first = mount();
  first.render();
  const { container, render } = mount();
  render(["name"]);
  const name = container.querySelector('input[data-field="name"]');
  expect(document.activeElement).toBe(name);
  const refresh = container.querySelector("button");
  refresh?.focus();
  render(["name"]);
  expect(document.activeElement).toBe(refresh);
  render(["name"], "second");
  expect(document.activeElement).toBe(name);
  refresh?.focus();
  for (const path of [undefined, [], ["missing"], ["fixed"], ["items", "5"]]) {
    render(path);
    expect(document.activeElement).toBe(refresh);
  }
  render(["name"]);
  expect(document.activeElement).toBe(name);
});

test("links to the optional field's Set button without activating it", () => {
  const { render } = mount();
  render(["optional"]);
  expect(document.activeElement?.textContent).toBe("Set");
});

test("a model link focuses the trigger when its options arrive", async () => {
  const { container, render } = mount();
  render(["model"]);
  await expect
    .poll(
      () =>
        document.activeElement ===
        container.querySelector("fieldset button:enabled")
    )
    .toBe(true);
});

test("a collection link reveals its summary without focusing Remove or Add", () => {
  const { container, render } = mount();
  render(["items"]);
  expect(document.activeElement).toBe(
    container.querySelector("details details > summary")
  );
});

test("a late model response leaves the person's next control focused", async () => {
  const { container, render } = mount();
  render(["model"]);
  const refresh = container.querySelector("button");
  refresh?.focus();
  await expect
    .poll(() => container.querySelector("fieldset button:enabled"))
    .not.toBeNull();
  expect(document.activeElement).toBe(refresh);
});
