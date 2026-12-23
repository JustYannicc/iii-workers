// @vitest-environment happy-dom
// The kit's copy button as the page draws it. A console opened at a plain http address has no
// navigator.clipboard at all; happy-dom always has one, so that path is tried in a real browser.
import assert from "node:assert/strict";

import { CopyButton } from "console-blocks/copy-button";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test } from "vitest";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const TEXT = "https://here.example.com/connect/callback";

const press = async () => {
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
      createElement(CopyButton, { label: "Copy the address", value: TEXT })
    );
  });
  const button = container.querySelector("button");
  assert.ok(button);
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
  assert.equal(document.querySelector("textarea"), null);
  return { said: container.querySelector('[role="status"]')?.textContent };
};

test("it writes to the clipboard and says Copied", async () => {
  const { said } = await press();
  assert.equal(said, "Copied");
  assert.equal(await navigator.clipboard.readText(), TEXT);
});
