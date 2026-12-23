// @vitest-environment happy-dom
// A field with a known list: a choice sends its value, and one the list does not have is sent as
// typed. The list itself opens only in a real browser.
import assert from "node:assert/strict";

import type { Choice } from "console-blocks/choice-input";
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test } from "vitest";

import { IDENTITY_CENTER_REGIONS } from "../../src/identity-center-regions.ts";
import { SiteChoice } from "../../ui/src/site-choice.tsx";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const mount = (options?: readonly Choice[]) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const sent: string[] = [];
  const Form = () => {
    const [value, setValue] = useState("");
    return createElement(SiteChoice, {
      id: "place",
      label: "Region",
      onChange: (next) => {
        sent.push(next);
        setValue(next);
      },
      options,
      value,
    });
  };
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  act(() => {
    root.render(createElement(Form));
  });
  const field = container.querySelector("input");
  assert.ok(field);
  const type = async (text: string) => {
    const native = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    );
    await act(async () => {
      field.focus();
      field.click();
      await Promise.resolve();
    });
    await act(async () => {
      native?.set?.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
      await Promise.resolve();
    });
  };
  return { field, sent, type };
};

test("a choice, by its name, sends its value and shows its name", async () => {
  const { field, sent, type } = mount(IDENTITY_CENTER_REGIONS);
  assert.equal(field.getAttribute("role"), "combobox");
  await type("switzerland (eu-central-2)");
  assert.equal(sent.at(-1), "eu-central-2");
  await act(async () => {
    field.blur();
    await Promise.resolve();
  });
  assert.equal(field.value, "Switzerland (eu-central-2)");
});

test("the region itself, typed, and one the list does not have are sent as they are", async () => {
  const { field, sent, type } = mount(IDENTITY_CENTER_REGIONS);
  await type("us-east-1");
  assert.equal(sent.at(-1), "us-east-1");
  // Still as typed, so it can be corrected; its name comes on leaving the field.
  assert.equal(field.value, "us-east-1");
  await type("xx-north-9");
  await act(async () => {
    field.blur();
    await Promise.resolve();
  });
  assert.equal(sent.at(-1), "xx-north-9");
  assert.equal(field.value, "xx-north-9");
});

test("without a list it is a plain text field", async () => {
  const { field, sent, type } = mount();
  assert.equal(field.getAttribute("role"), null);
  await type("git.example.com");
  assert.equal(sent.at(-1), "git.example.com");
});
