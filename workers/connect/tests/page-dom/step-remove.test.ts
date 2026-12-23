// @vitest-environment happy-dom
// Remove on an account its worker signed in, through the row as the page draws it (step-flow.tsx):
// the dialog says what a removal does, and what the worker says it does beyond this machine.
import assert from "node:assert/strict";

import { test } from "vitest";

import type { StepRow } from "../../ui/src/steps.ts";
import { dialog } from "./flow-dom.ts";
import { drawStep } from "./step-page.ts";

const ROW: StepRow = {
  accounts: [{ account: "main", name: "@someone", status: "connected" }],
  accounts_kept: "several",
  id: "chat-bridge-chat",
  name: "Chat",
  reach: "running",
  worker: "chat-bridge",
};
const HERE = "Chat signs @someone out on this machine, and iii stops using it.";
const REMOVING = "Chat may sign you out in your browser too.";

test.each([
  ["nothing when it says nothing", ROW, HERE],
  [
    "what the worker says it does elsewhere",
    { ...ROW, removing: REMOVING },
    `${HERE} ${REMOVING}`,
  ],
])(
  "the Remove dialog adds %s, and Cancel removes nothing",
  async (_what, row, says) => {
    const page = await drawStep(row);
    await page.choose("@someone", "Remove");
    assert.equal(dialog().querySelector("p")?.textContent, says);
    await page.pressDialog("Cancel");
    assert.deepEqual(page.asked(), []);
    await page.choose("@someone", "Remove");
    await page.pressDialog("Remove");
    assert.deepEqual(page.asked(), [
      ["connect::steps::forget", { account: "main", service: ROW.id }],
    ]);
  }
);
