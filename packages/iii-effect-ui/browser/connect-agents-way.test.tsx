/// <reference lib="es2024.collection" />
// Connect groups accounts with Map.groupBy, as its own ES2024 page project does.
// Native checkbox and radio keyboard behavior in a narrow Connections pane.
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test } from "vitest";
import { page, userEvent } from "vitest/browser";

import { sample } from "../../../workers/connect/ui/fixtures/sample.ts";
import { useAgentsWay } from "../../../workers/connect/ui/src/one-flow/agents-way.tsx";
import { suitesOf } from "../../../workers/connect/ui/src/suites.ts";

const Editor = () => {
  const suite = suitesOf(sample.services, sample.accounts, sample.clients).find(
    ({ id }) => id === "google"
  );
  const row = suite?.accounts[0];
  if (suite === undefined || row === undefined) {
    throw new Error("Missing sample account");
  }
  const { blocked, control } = useAgentsWay(
    suite,
    {
      ...row,
      agentsWay: {
        account_id: "00000000-0000-4000-8000-000000000001",
        agents_after_untick: "by_date",
        agents_use: "api",
        ready: true,
        without_tool: "undecided",
      },
    },
    []
  );
  return (
    <>
      {control}
      <button disabled={blocked} type="button">
        Save
      </button>
    </>
  );
};

test("the agent choice is labelled and works by keyboard at 360 px", async () => {
  await page.viewport(360, 640);
  const pane = document.createElement("div");
  pane.style.padding = "16px";
  document.body.append(pane);
  const root = createRoot(pane);
  onTestFinished(() => {
    root.unmount();
    pane.remove();
  });
  flushSync(() => {
    root.render(<Editor />);
  });
  const toggle = page.getByRole("checkbox", {
    name: "Agents use Google's own tools",
  });
  const normal = page.getByRole("radio", { name: "Use the normal way" });
  const refuse = page.getByRole("radio", { name: "Don't do it" });
  const save = page.getByRole("button", { name: "Save" });
  await userEvent.keyboard("{Tab}");
  await expect.element(toggle).toHaveFocus();
  await userEvent.keyboard(" ");
  await expect.element(save).toBeDisabled();
  await expect
    .element(
      page.getByRole("group", {
        name: "Where Google has no tool for something:",
      })
    )
    .toBeVisible();
  expect(pane.scrollWidth).toBeLessThanOrEqual(pane.clientWidth);
  await userEvent.keyboard("{Tab}");
  await expect.element(normal).toHaveFocus();
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(refuse).toBeChecked();
  await userEvent.keyboard("{Tab}");
  await expect.element(save).toHaveFocus();
});
