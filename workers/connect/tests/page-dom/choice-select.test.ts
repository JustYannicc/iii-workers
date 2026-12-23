// @vitest-environment happy-dom
// A dropdown of few choices has no field to type in, and is used from the keyboard all the same.
import assert from "node:assert/strict";

import { ChoiceSelect } from "console-blocks/choice-select";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test, vi } from "vitest";

import { buttonIn, click } from "./flow-dom.ts";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const optionsOf = (count: number) =>
  Array.from({ length: count }, (_, at) => ({
    label: `App ${at}`,
    value: `app-${at}`,
  }));

const press = async (key: string) => {
  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key })
    );
    await Promise.resolve();
  });
};

/** The dropdown with so many choices, and what was picked in it. */
const draw = (count: number) => {
  const picked: string[] = [];
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  act(() => {
    root.render(
      createElement(ChoiceSelect, {
        label: "OAuth app",
        onChange: (value: string) => {
          picked.push(value);
        },
        options: optionsOf(count),
        value: "app-0",
      })
    );
  });
  return { container, picked };
};

test("a letter typed over a short list drops nothing", async () => {
  const { container, picked } = draw(2);
  await click(buttonIn(container, "OAuth app"));
  await vi.waitFor(() => {
    assert.equal(document.activeElement?.tagName, "INPUT");
  });
  const typed = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    key: "x",
  });
  act(() => {
    document.activeElement?.dispatchEvent(typed);
  });
  assert.equal(typed.defaultPrevented, true);
  await press("ArrowDown");
  await press("Enter");
  assert.deepEqual(picked, ["app-1"]);
});

test.each([2, 7])(
  "of %i choices the arrow keys and Enter pick one",
  async (count) => {
    const { container, picked } = draw(count);
    await click(buttonIn(container, "OAuth app"));
    await vi.waitFor(() => {
      assert.equal(document.activeElement?.tagName, "INPUT");
    });
    await press("ArrowDown");
    await press("Enter");
    assert.deepEqual(picked, ["app-1"]);
  }
);
