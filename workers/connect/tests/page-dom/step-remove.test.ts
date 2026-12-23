// @vitest-environment happy-dom
// Remove on an account its worker signed in, through the row as the page draws it (step-rows.tsx):
// the dialog says what a removal does, and what the worker says it does beyond this machine.
import assert from "node:assert/strict";

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test } from "vitest";

import { RowDialogs } from "../../ui/src/row-dialogs.ts";
import { StepRowView } from "../../ui/src/step-rows.tsx";
import type { StepRow } from "../../ui/src/steps.ts";

declare global {
  // React's switch for act() outside a test library.
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const ROW: StepRow = {
  accounts: [{ account: "main", name: "@someone", status: "connected" }],
  accounts_kept: "several",
  id: "chat-bridge-chat",
  name: "Chat",
  reach: "running",
  worker: "chat-bridge",
};
const HERE = "Chat signs @someone out on this machine, and iii stops using it.";

/** Presses Remove and answers no: what the person was asked. */
const asked = (row: StepRow) => {
  const said: unknown[] = [];
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const dialogs = {
    confirm: async ({ description }: { readonly description?: unknown }) => {
      said.push(description);
      return await Promise.resolve(false);
    },
    ConfirmDialog: () => null,
  };
  act(() => {
    root.render(
      createElement(
        RowDialogs,
        { value: dialogs },
        createElement(StepRowView, { panels: undefined, row, secondary: false })
      )
    );
  });
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  const remove = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Remove @someone"]'
  );
  assert.ok(remove);
  act(() => {
    remove.click();
  });
  return said;
};

test("the Remove dialog adds what the worker says a removal does elsewhere, and nothing when it says nothing", () => {
  assert.deepEqual(asked(ROW), [HERE]);
  const removing = "Chat may sign you out in your browser too.";
  assert.deepEqual(asked({ ...ROW, removing }), [`${HERE} ${removing}`]);
});
