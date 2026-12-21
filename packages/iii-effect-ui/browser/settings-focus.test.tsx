import type { ConfigFormProps, Host } from "@iii-dev/console-ui";
import { uiClasses } from "@iii-dev/console-ui/ui-classes";
import type { ComponentType } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test } from "vitest";

import { registerSettings } from "../src/settings-form.tsx";
import { fakeConsole } from "../src/testing.ts";

const unregister = () => {
  // This host is private to the test.
};

const mount = () => {
  const forms: ComponentType<ConfigFormProps>[] = [];
  const host: Host = {
    components: {},
    configForms: {
      register: (_, component) => {
        forms.push(component);
        return unregister;
      },
    },
    functionCalls: { register: () => unregister },
    iii: fakeConsole((id) =>
      id.endsWith("settings-models") ? { options: [] } : { needs: [] }
    ).iii,
    pages: { register: () => unregister },
    path: "/",
    uiClasses,
    useTheme: () => "light",
  };
  registerSettings(host, "example");
  const [Form] = forms;
  if (!Form) {
    throw new Error("Missing settings form");
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  onTestFinished(() => {
    root.unmount();
    container.remove();
  });
  const render = (focusField?: string[], id = "example") => {
    flushSync(() => {
      root.render(
        <Form
          id={id}
          schema={{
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
          }}
          value={{
            name: "A",
            "items.0": "B",
            items: ["a"],
            other: [],
            model: "",
            fixed: "C",
          }}
          focusField={focusField}
          onChange={() => {
            throw new Error("Focus changed the draft");
          }}
        />
      );
    });
  };
  return { container, render };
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
