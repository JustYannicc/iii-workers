// @vitest-environment happy-dom
// The key form of a declared service's row, rendered with React in a DOM: a key given once is given
// (its button says so, and never Connect), any other declared key is connected as on any key row,
// and nothing on the form names a worker or where the key is kept.
import assert from "node:assert/strict";

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test } from "vitest";

import type {
  AppControls,
  ControlButtonProps,
  ControlInputProps,
} from "../../ui/src/app-needed.tsx";
import { KeyForm } from "../../ui/src/key-form.tsx";
import type { DeclaredRow, SuiteRow } from "../../ui/src/suites.ts";

declare global {
  // React's switch for act() outside a test library.
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

/** A worker's or a secret's name, or how the copy is made: none may reach the person. */
const INTERNAL = /tailscale|TS_AUTH|_KEY\b|egress|store_as|secret:\/\//iu;

const PlainButton = ({ children, type, onClick }: ControlButtonProps) =>
  createElement("button", { onClick, type }, children);

const PlainInput = ({ id, onChange, placeholder, value }: ControlInputProps) =>
  createElement("input", { id, onChange, placeholder, value });

const controls: AppControls = { Button: PlainButton, Input: PlainInput };

const row = (declared: DeclaredRow): SuiteRow => ({
  accounts: [],
  canName: false,
  connect: { input: { service: "network-join" }, kind: "sign-in" },
  declared,
  id: "network-join",
  keyHere: { service: "network-join" },
  name: "Network join",
  services: [{ id: "network-join", name: "Network join" }],
  takes: "key",
});

const render = (suite: SuiteRow) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      createElement(KeyForm, {
        controls,
        onLink: async () => {
          await Promise.resolve();
        },
        suite,
      })
    );
  });
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  const button = container.querySelector("button[type=submit]");
  assert.ok(button instanceof HTMLButtonElement, "the form has its button");
  return { button, text: container.textContent ?? "" };
};

test("a key given once is given, never connected, and its form names no worker or secret", () => {
  const { button, text } = render(
    row({
      keptElsewhere: false,
      kind: "one_time",
      owner: "running",
      readers: "owner",
    })
  );
  assert.equal(button.textContent, "Give the key");
  assert.doesNotMatch(text, /Connect/u);
  assert.doesNotMatch(text, INTERNAL);
  const stored = render(
    row({
      keptElsewhere: true,
      kind: "one_time",
      owner: "running",
      readers: "owner",
    })
  );
  assert.equal(stored.button.textContent, "Give a new key");
  assert.doesNotMatch(stored.text, INTERNAL);
  const again = render(
    row({
      givenAt: "2026-12-19T12:00:00.000Z",
      keptElsewhere: true,
      kind: "one_time",
      owner: "not_running",
      readers: "owner",
    })
  );
  assert.equal(again.button.textContent, "Give a new key");
  assert.doesNotMatch(again.text, INTERNAL);
});

test("any other declared key is connected as on any key row", () => {
  const { button, text } = render(
    row({
      keptElsewhere: false,
      kind: "key",
      owner: "running",
      readers: "none",
    })
  );
  assert.equal(button.textContent, "Connect Network join");
  assert.doesNotMatch(text, INTERNAL);
});
