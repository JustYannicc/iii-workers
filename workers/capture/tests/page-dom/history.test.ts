// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { ConsolePage } from "iii-effect-ui/react";
import { fakeConsole } from "iii-effect-ui/testing";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test } from "vitest";

import { get, list } from "../../src/contracts.ts";
import type { Preview } from "../../src/contracts.ts";
import { History } from "../../ui/src/history.tsx";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const note: Preview = {
  audio: "",
  createdAt: 1_700_000_000_000,
  id: "second",
  source: "mac",
  text: "Remember the keys",
  title: "Keys",
  truncated: false,
};

const pane = async () => {
  const host = fakeConsole((id, input) => {
    if (id === list.id) {
      return [{ ...note, id: "first", title: "Bag" }, note];
    }
    assert.equal(id, get.id);
    assert.deepEqual(input, { id: note.id });
    return note;
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  await act(async () => {
    root.render(
      createElement(ConsolePage, {
        host,
        children: createElement(History, { empty: null }),
      })
    );
    await Promise.resolve();
  });
  return container;
};

const opener = (container: HTMLElement) => {
  const button = container.querySelector(
    'button[aria-label="Open capture: Keys"]'
  );
  assert.ok(button instanceof HTMLButtonElement);
  return button;
};

test("Back restores the row in the pane that opened it when both panes list the same captures", async () => {
  const left = await pane();
  const right = await pane();
  const other = opener(left);
  const row = opener(right);
  await act(async () => {
    row.focus();
    row.click();
    await Promise.resolve();
  });
  const back = right.querySelector("button");
  assert.ok(back);
  assert.equal(back.textContent, "Back to captures");
  assert.equal(right.querySelector("h2")?.textContent, note.title);
  act(() => {
    back.focus();
    back.click();
  });
  assert.ok(
    document.activeElement !== other,
    "Back moved focus to the left pane"
  );
  assert.ok(
    document.activeElement === opener(right),
    "focus returns to the right pane's Keys row"
  );
  assert.ok(opener(left) === other);
});
