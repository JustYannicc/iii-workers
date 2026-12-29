// @vitest-environment happy-dom
// The sign-in for agents that has ended, on the row of the account it belongs to: its button starts
// that sign-in alone, and the dialog calls it done only once the row has it again, never because the
// account itself works, which it did all along.
import assert from "node:assert/strict";

import { act } from "react";
import { test } from "vitest";

import { NOT_FINISHED } from "../../ui/src/failure-words.ts";
import type { Action, SuiteRow } from "../../ui/src/suites.ts";
import { buttonIn, dialog } from "./flow-dom.ts";
import { drawFlow as draw, PAGE, suite } from "./flow-row.ts";

const ENDED =
  "Agents need a new sign-in at Google. Gmail and the rest still work.";
const RENEW: Action = {
  input: { account: "main", service: "google-agent-tools" },
  kind: "sign-in",
};

const all = suite("google");
/** The account that works, alone: with its sign-in for agents, and with one that has ended. */
const works: SuiteRow = {
  ...all,
  accounts: all.accounts.filter(({ account }) => account === "main"),
};
const ended: SuiteRow = {
  ...works,
  accounts: works.accounts.map((row) => ({
    ...row,
    partEnded: { renew: RENEW, said: ENDED },
  })),
};

/** Presses the one button on the ended row, and waits for the person at the service. */
const pressed = () => {
  const drawn = draw(ended);
  assert.ok(drawn.container.textContent.includes(ENDED));
  const buttons = [...drawn.container.querySelectorAll("button")].filter(
    ({ textContent }) => textContent.trim() === "Sign in again"
  );
  assert.equal(buttons.length, 1);
  act(() => {
    buttons[0]?.click();
  });
  assert.deepEqual(
    drawn.starts.map(({ input }) => input),
    [RENEW.input]
  );
  drawn.render({ suite: ended, wait: { name: "Google", suite: "google" } });
  assert.match(dialog().textContent, /Sign in at Google in the tab/u);
  return drawn;
};

test("its button signs in for agents alone, and is done once the row has it again", () => {
  const { container, render } = pressed();
  render({ page: { ...PAGE, reading: true }, suite: ended });
  // The lists are on their way: nothing is said of how it ended yet.
  assert.ok(!dialog().textContent.includes(NOT_FINISHED));
  assert.doesNotMatch(dialog().textContent, /Connected/u);
  render({ suite: works });
  assert.match(dialog().textContent, /Connected/u);
  assert.ok(!dialog().textContent.includes(NOT_FINISHED));
  assert.ok(!container.textContent.includes(ENDED));
});

test("with nothing granted it is not called done, though the account works", () => {
  const { container, render, starts } = pressed();
  render({ suite: ended });
  assert.ok(dialog().textContent.includes(NOT_FINISHED));
  assert.doesNotMatch(dialog().textContent, /Connected/u);
  assert.ok(container.textContent.includes(ENDED));
  // Trying again asks for the same alone, never for the whole account.
  act(() => {
    buttonIn(dialog(), "Try again").click();
  });
  assert.deepEqual(
    starts.map(({ input }) => input),
    [RENEW.input, RENEW.input]
  );
});

test("what checks the account stands behind when it last worked, not behind the agents' line", () => {
  const { container } = draw(ended);
  const line = [...container.querySelectorAll("span")].find(
    ({ children, textContent }) =>
      textContent.endsWith("Check now") && children.length > 0
  );
  assert.ok(line !== undefined);
  assert.ok(!line.textContent.includes(ENDED), line.textContent);
});
