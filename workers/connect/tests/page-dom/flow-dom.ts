// The one row, dialog and menu as a person uses them, for every page test: an account's line by its
// name, its menu's entries, and the dialog that is open.
import assert from "node:assert/strict";

import { act } from "react";

/** Presses, and lets what the press started answer. */
export const click = async (element: HTMLElement) => {
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
};

/** Whether the page has such an element, as an answer that prints as one word. */
export const has = (within: ParentNode, selector: string) =>
  within.querySelector(selector) !== null;

const nameOf = (button: Element) =>
  button.getAttribute("aria-label") ?? button.textContent.trim();

export const findButton = (within: ParentNode, name: string) =>
  [...within.querySelectorAll("button")].find((each) => nameOf(each) === name);

export const buttonIn = (within: ParentNode, name: string) => {
  const found = findButton(within, name);
  assert.ok(found, `there is a button ${name}`);
  return found;
};

const openDialog = () =>
  document.querySelector<HTMLElement>("[role=dialog]") ?? undefined;

/** Whether a dialog is open: a failed assertion on the element itself would print the whole page. */
export const dialogIsOpen = () => openDialog() !== undefined;

export const dialog = () => {
  const found = openDialog();
  assert.ok(found, "a dialog is open");
  return found;
};

/**
 * One of an account's buttons, by what it does: one without a name of its own says its service as
 * well, since other services have an account called the same.
 */
export const findOwn = (within: ParentNode, does: string, account: string) =>
  [...within.querySelectorAll("button")].find((each) => {
    const name = nameOf(each);
    return (
      name === `${does} ${account}` || name.startsWith(`${does} ${account} at `)
    );
  });

const ownButton = (within: ParentNode, does: string, account: string) => {
  const found = findOwn(within, does, account);
  assert.ok(found, `there is a button ${does} ${account}`);
  return found;
};

export const pressIn = async (within: ParentNode, name: string) => {
  await click(buttonIn(within, name));
};

/** Presses the one button of an account that does not work, such as Sign in or Try again. */
export const fix = async (
  container: ParentNode,
  account: string,
  does: string
) => {
  await click(ownButton(lineOf(container, account), `${does}:`, account));
};

/** Presses the dialog's own button, such as Sign in: off, it sends nothing. */
export const send = async (name = "Sign in") => {
  const button = buttonIn(dialog(), name);
  if (button.disabled) {
    return;
  }
  const form = dialog().querySelector("form");
  assert.ok(form, "the dialog has a form");
  await act(async () => {
    form.requestSubmit();
    await Promise.resolve();
  });
};

/** What the page's chosen tab shows: the one it leaves can still hold the same accounts. */
const chosen = (container: ParentNode): ParentNode => {
  const id = container
    .querySelector('[role="tab"][aria-selected="true"]')
    ?.getAttribute("aria-controls");
  return container.querySelector(`[id="${id}"]`) ?? container;
};

/** An account's line, by the name it shows. */
export const lineOf = (container: ParentNode, account: string) => {
  const line = [...chosen(container).querySelectorAll("section li")].find(
    (each) => each.querySelector("span.font-medium")?.textContent === account
  );
  assert.ok(line, `there is an account ${account}`);
  return line;
};

/** What each account is called, in the row's order. */
export const accountsIn = (container: ParentNode) =>
  [...chosen(container).querySelectorAll("section li")].map(
    (each) => each.querySelector("span.font-medium")?.textContent
  );

/** An account's menu, opened if it is not: its entries, and which of them are off. */
export const menuOf = async (container: ParentNode, account: string) => {
  if (document.querySelector('[role="menu"]') === null) {
    await click(ownButton(lineOf(container, account), "More for", account));
  }
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(
    (item) => ({
      item,
      name: item.textContent,
      off: item.getAttribute("aria-disabled") === "true",
      why:
        document.querySelector(
          `[id="${item.getAttribute("aria-describedby") ?? ""}"]`
        )?.textContent ?? undefined,
    })
  );
};

/** Chooses an entry of an account's menu. */
export const choose = async (
  container: ParentNode,
  account: string,
  name: string
) => {
  const entries = await menuOf(container, account);
  const found = entries.find((each) => each.name === name);
  assert.ok(found, `no ${name} in the menu of ${account}`);
  assert.equal(found.off, false, `${name} is off for ${account}`);
  await click(found.item);
};

export const isOff = async (
  container: ParentNode,
  account: string,
  name: string
) => {
  const entries = await menuOf(container, account);
  const found = entries.find((each) => each.name === name);
  assert.ok(found, `no ${name} in the menu of ${account}`);
  return found.off;
};

/** Types into a field as a person does: the browser's own setter, then the input event. */
export const type = (field: HTMLInputElement, text: string) => {
  const native:
    | { readonly set?: (this: HTMLInputElement, next: string) => void }
    | undefined = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value"
  );
  assert.ok(native?.set, "the DOM has an input value setter");
  act(() => {
    native.set?.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

/** Renames an account through its menu. */
export const rename = async (
  container: ParentNode,
  account: string,
  to: string
) => {
  await choose(container, account, "Rename");
  const field = dialog().querySelector("input");
  assert.ok(field);
  type(field, to);
  await send("Save");
};
