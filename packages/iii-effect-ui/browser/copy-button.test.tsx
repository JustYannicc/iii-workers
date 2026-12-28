// console-blocks' copy button in an open dialog, in a Chrome that refuses the clipboard API. A console
// at a plain http address goes the same way, since it has none: the dialog holds the focus, and the
// older copy command takes only what is selected.
import { useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";

import { CopyButton } from "../../console-blocks/src/copy-button.tsx";
import { Dialog } from "../../console-blocks/src/dialog.tsx";

const TEXT = "https://here.example.com/connect/callback";

const InDialog = () => {
  const [open, setOpen] = useState(true);
  return (
    <Dialog
      onClose={() => {
        setOpen(false);
      }}
      open={open}
      title="Address"
    >
      <CopyButton label="Copy the address" value={TEXT} />
    </Dialog>
  );
};

const mount = () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  onTestFinished(() => {
    root.unmount();
    container.remove();
  });
  flushSync(() => {
    root.render(<InDialog />);
  });
};

/** What the browser's copy command took, for the length of the test. */
const copies = () => {
  const taken: string[] = [];
  const listen = () => {
    const field = document.activeElement;
    taken.push(field instanceof HTMLTextAreaElement ? field.value : "");
  };
  document.addEventListener("copy", listen);
  onTestFinished(() => {
    document.removeEventListener("copy", listen);
  });
  return taken;
};

/** What Chrome answers a page that wants to write to the clipboard, in this test's own context. */
const clipboardWrites = async (setting: "denied" | "prompt") => {
  const { targetInfo } = await cdp().send("Target.getTargetInfo");
  await cdp().send("Browser.setPermission", {
    browserContextId: targetInfo.browserContextId,
    permission: { name: "clipboard-write" },
    setting,
  });
};

test("it copies from an open dialog when the clipboard API is refused, and leaves the dialog as it was", async () => {
  await clipboardWrites("denied");
  onTestFinished(async () => {
    await clipboardWrites("prompt");
  });
  const taken = copies();
  mount();
  const button = page.getByRole("button", { name: "Copy the address" });
  // By key: without the page's stylesheet the dialog's backdrop lies over the button.
  await expect.element(button).toBeVisible();
  document
    .querySelector<HTMLElement>('[aria-label="Copy the address"]')
    ?.focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByRole("status")).toHaveTextContent("Copied");
  // Empty had the clipboard API taken it after all.
  expect(taken).toEqual([TEXT]);
  expect(document.querySelector("textarea")).toBeNull();
  await expect.element(page.getByRole("dialog")).toBeVisible();
  await expect.element(button).toHaveFocus();
});
