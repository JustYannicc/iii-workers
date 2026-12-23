// Pressing the one row's dialog and menu, which are drawn outside the page's own element.
import assert from "node:assert/strict";

import { act } from "react";

/** The open dialog, or none. */
export const dialogNow = () =>
  document.querySelector<HTMLElement>('[role="dialog"]') ?? undefined;

export const dialog = () => {
  const found = dialogNow();
  assert.ok(found, `a dialog is open: ${document.body.textContent}`);
  return found;
};

export const dialogText = () => dialogNow()?.textContent ?? "";

/** What the dialog's buttons say. */
export const dialogButtons = () =>
  [...dialog().querySelectorAll("button")].map(
    (each) => each.getAttribute("aria-label") ?? each.textContent
  );

const click = async (element: HTMLElement) => {
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
};

export const pressInDialog = async (name: string) => {
  const found = [...dialog().querySelectorAll("button")].find(
    (each) => (each.getAttribute("aria-label") ?? each.textContent) === name
  );
  assert.ok(found, `${name} in: ${dialogText()}`);
  if (found.type === "submit") {
    await act(async () => {
      const form = document.querySelector(
        `#${CSS.escape(found.getAttribute("form") ?? "")}`
      );
      assert.ok(form instanceof HTMLFormElement);
      form.requestSubmit();
      await Promise.resolve();
    });
    return;
  }
  await click(found);
};

const menuItems = () => [
  ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
];

type Press = (label: string) => Promise<void>;

/** What an account's menu offers. */
export const menuOf = async (press: Press, account: string) => {
  await press(`More for ${account}`);
  const items = menuItems().map(({ textContent }) => textContent);
  await press(`More for ${account}`);
  return items;
};

export const pressInMenu = async (
  press: Press,
  account: string,
  entry: string
) => {
  await press(`More for ${account}`);
  const item = menuItems().find(({ textContent }) => textContent === entry);
  assert.ok(item, `${entry} in the menu of ${account}`);
  await click(item);
};
