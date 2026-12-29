// @vitest-environment happy-dom
// OAuth apps named after an email or a phone number, on the whole Connections page: on a stream or a
// shared screen no such name is in the document, wherever an app is named, and none is lost.
import assert from "node:assert/strict";

import { act } from "react";
import { test, vi } from "vitest";

import { updateClient } from "../../src/contracts.ts";
import {
  dialog,
  dialogIsOpen,
  lineOf,
  pressIn,
  send,
  type,
} from "./flow-dom.ts";
import {
  ADA,
  BO,
  appNamed,
  broadcast,
  everything,
  heldNow,
  onStream,
  show,
  title,
} from "./named-world.ts";

/** An email, a phone number, or a name made from an email, however it is written. */
const DETAIL = /example[ .-]com|\+41|79[ -]000/giu;
const hits = (text: string) => text.match(DETAIL)?.length ?? 0;

/**
 * One used by an account, one made from Bo's email, one of a person's own name, one with a number.
 * Two have a Client ID that is an email or a phone number, one of them for agents too.
 */
const apps = () => [
  appNamed("ada@example.com", {
    accounts_bound: [ADA.account],
    client_id: "+41 79 000 00 08",
    default: true,
  }),
  appNamed("Bo Example.com app"),
  appNamed("OAuth app 2", {
    agents: {
      client_id: "dana@example.com",
      how: "Mark it for agents.",
      secret_set: true,
    },
    client_id: "cleo@example.com",
  }),
  appNamed("+41 79 000 00 09"),
];

const showApps = async () => {
  const page = await show({ accounts: [ADA, BO], clients: apps() });
  await page.press("OAuth apps");
  return page;
};

/** The rows of the list of apps, each with its Edit; the accounts stay drawn behind it. */
const rowsIn = (container: HTMLElement) =>
  [...container.querySelectorAll("li")].filter((row) =>
    [...row.querySelectorAll("button")].some(
      ({ textContent }) => textContent === "Edit"
    )
  );
const labelsIn = (within: ParentNode) =>
  [...within.querySelectorAll("button")].map(
    (each) => each.getAttribute("aria-label") ?? each.textContent
  );
/** What Edit is called in each row. */
const editsIn = (container: HTMLElement) =>
  rowsIn(container).map((row) =>
    labelsIn(row).find((label) => label.startsWith("Edit"))
  );
/** Presses Edit or Remove of the app at this place in the list, whatever it is called there. */
const pressAt = async (container: HTMLElement, at: number, does: string) => {
  const found = [
    ...(rowsIn(container)[at]?.querySelectorAll("button") ?? []),
  ].find(({ textContent }) => textContent === does);
  assert.ok(found, `${does} at ${at}`);
  await act(async () => {
    found.click();
    await Promise.resolve();
  });
};
const fieldOf = (label: string) => {
  const found = [...dialog().querySelectorAll("label")].find(
    ({ textContent }) => textContent === label
  );
  const field = document.querySelector<HTMLInputElement>(
    `[id="${found?.htmlFor ?? ""}"]`
  );
  assert.ok(field, label);
  return field;
};
const nameField = () => fieldOf("Name");
const updates = ({ calls }: Awaited<ReturnType<typeof show>>) =>
  calls.flatMap(({ functionId, payload }) =>
    functionId === updateClient.id ? [payload] : []
  );
/** Saves the open form, and waits until it is closed. */
const saves = async () => {
  await send("Save");
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    assert.equal(dialogIsOpen(), false);
  });
};

test("on a shared screen no place that names an app holds an email or a phone number", async () => {
  await broadcast();
  const page = await showApps();
  const { container, press, said } = page;
  const found: Record<string, number> = {};
  const count = (place: string, text: string) => {
    found[place] = (found[place] ?? 0) + hits(text);
  };
  const whole = () => {
    count("the document, all moments", heldNow());
  };
  count("the list", container.textContent);
  count(
    "Edit's labels",
    labelsIn(container)
      .filter((label) => label.startsWith("Edit"))
      .join("\n")
  );
  count(
    "Remove's labels",
    labelsIn(container)
      .filter((label) => label.startsWith("Remove"))
      .join("\n")
  );
  whole();
  for (const at of [0, 1, 2, 3]) {
    // eslint-disable-next-line no-await-in-loop -- one dialog after the other
    await pressAt(container, at, "Edit");
    count("the form's title", title() ?? "");
    count("the form's Name", `${nameField().outerHTML} ${nameField().value}`);
    const id = fieldOf("Client ID");
    count("the form's Client ID", `${id.outerHTML} ${id.value}`);
    if (at === 2) {
      const agents = fieldOf("Client ID for agents");
      count(
        "the form's Client ID for agents",
        `${agents.outerHTML} ${agents.value}`
      );
    }
    whole();
    // eslint-disable-next-line no-await-in-loop -- one dialog after the other
    await pressIn(dialog(), "Cancel");
  }
  for (const at of [1, 3]) {
    // eslint-disable-next-line no-await-in-loop -- one dialog after the other
    await pressAt(container, at, "Remove");
    count("the question before Remove", dialog().outerHTML);
    whole();
    // eslint-disable-next-line no-await-in-loop -- one dialog after the other
    await pressIn(dialog(), "Cancel");
  }
  await press("Accounts");
  await press("Add account for Music");
  count("the app picked in a sign-in", dialog().outerHTML);
  const choice = dialog().querySelector<HTMLElement>('[role="combobox"]');
  assert.ok(choice);
  await act(async () => {
    choice.click();
    await Promise.resolve();
  });
  const options = [
    ...document.querySelectorAll<HTMLElement>('[role="option"]'),
  ];
  assert.equal(options.length, 4);
  count("the choice in a sign-in", options.map((o) => o.outerHTML).join("\n"));
  whole();
  await act(async () => {
    options[0]?.click();
    await Promise.resolve();
  });
  await pressIn(dialog(), "Edit");
  count("the form opened from a sign-in", dialog().outerHTML);
  whole();
  await pressIn(dialog(), "Close");
  await press("OAuth apps");
  await pressAt(container, 1, "Edit");
  await saves();
  whole();
  assert.match([...said.values()].join("\n"), /^Saved .* for Music\.$/mu);
  count("what is said once it is saved", [...said.values()].join("\n"));
  assert.deepEqual(
    found,
    Object.fromEntries(Object.keys(found).map((place) => [place, 0]))
  );
});

test("each covered app has a stand-in of its own, which no other app is called", async () => {
  await broadcast();
  const { container } = await showApps();
  assert.deepEqual(editsIn(container), [
    "Edit OAuth app 1 at Music",
    "Edit OAuth app 3 at Music",
    "Edit OAuth app 2",
    "Edit OAuth app 4 at Music",
  ]);
  assert.match(container.textContent, /OAuth app 1.*Account 1/u);
});

test("saved untouched or emptied again, a covered name is kept, and nothing stands in for it", async () => {
  await broadcast();
  const page = await showApps();
  await pressAt(page.container, 0, "Edit");
  assert.deepEqual(
    [nameField().value, nameField().placeholder],
    ["", "Leave empty to keep it"]
  );
  await saves();
  await pressAt(page.container, 1, "Edit");
  type(nameField(), "Stu");
  type(nameField(), "");
  await saves();
  assert.equal(updates(page).length, 2);
  assert.doesNotMatch(JSON.stringify(updates(page)), /"name"/u);
  await pressAt(page.container, 3, "Edit");
  type(nameField(), "Studio");
  await saves();
  assert.match(JSON.stringify(updates(page).at(-1)), /"name":"Studio"/u);
  await onStream(false);
  const names = editsIn(page.container);
  assert.deepEqual(names, [
    "Edit ada@example.com",
    "Edit Bo Example.com app",
    "Edit OAuth app 2",
    "Edit Studio",
  ]);
});

test("the switch covers the name in an open form and brings it back; what was typed instead is gone", async () => {
  const page = await showApps();
  await pressAt(page.container, 0, "Edit");
  assert.equal(title(), "Edit ada@example.com");
  assert.equal(nameField().value, "ada@example.com");
  await broadcast();
  assert.equal(title(), "Edit OAuth app 1");
  assert.equal(nameField().value, "");
  assert.equal(hits(heldNow()), 0);
  await onStream(false);
  assert.equal(nameField().value, "ada@example.com");
  type(nameField(), "bo@exam");
  await onStream(true);
  assert.equal(nameField().placeholder, "Type it again");
  await send("Save");
  assert.match(dialog().textContent, /Give the app a name\./u);
  assert.deepEqual(updates(page), []);
});

test("the switch covers the list, and the question before an app is removed", async () => {
  const page = await showApps();
  assert.match(page.container.textContent, /ada@example\.com/u);
  await pressAt(page.container, 1, "Remove");
  assert.equal(title(), "Remove Bo Example.com app?");
  await broadcast();
  assert.equal(title(), "Remove OAuth app 3?");
  assert.equal(hits(everything()), 0);
  await onStream(false);
  assert.equal(title(), "Remove Bo Example.com app?");
  assert.match(page.container.textContent, /\+41 79 000 00 09/u);
});

test("off a shared screen a saved app is said by its name, and its account says the email", async () => {
  const page = await showApps();
  await pressAt(page.container, 3, "Edit");
  await saves();
  assert.match(
    [...page.said.values()].join("\n"),
    /^Saved \+41 79 000 00 09 for Music\.$/mu
  );
  await page.press("Accounts");
  lineOf(page.container, "ada@example.com");
});

test("a covered Client ID is kept unless another is typed, and is back once the mode is off", async () => {
  const page = await showApps();
  await pressAt(page.container, 2, "Edit");
  const values = () =>
    ["Client ID", "Client ID for agents"].map((label) => fieldOf(label).value);
  assert.deepEqual(values(), ["cleo@example.com", "dana@example.com"]);
  await broadcast();
  assert.equal(hits(heldNow()), 0);
  assert.deepEqual(values(), ["", ""]);
  assert.match(
    page.container.textContent,
    /Client ID hidden in broadcast mode/u
  );
  await onStream(false);
  assert.deepEqual(values(), ["cleo@example.com", "dana@example.com"]);
  await onStream(true);
  // Emptied again it is kept too, and the form goes out.
  type(fieldOf("Client ID"), "other");
  type(fieldOf("Client ID"), "");
  assert.deepEqual(
    [fieldOf("Client ID").placeholder, fieldOf("Client ID").required],
    ["Leave empty to keep it", false]
  );
  await saves();
  await pressAt(page.container, 0, "Edit");
  assert.deepEqual(
    [fieldOf("Client ID").placeholder, fieldOf("Client ID").disabled],
    ["Hidden in broadcast mode", true]
  );
  await saves();
  assert.equal(updates(page).length, 2);
  assert.doesNotMatch(JSON.stringify(updates(page)), /client_id|agents/u);
  await pressAt(page.container, 2, "Edit");
  type(fieldOf("Client ID"), "client-7");
  await saves();
  assert.match(JSON.stringify(updates(page).at(-1)), /"client_id":"client-7"/u);
});
