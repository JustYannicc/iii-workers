import type { Host } from "@iii-dev/console-ui";
import { uiClasses } from "@iii-dev/console-ui/ui-classes";
import { constVoid } from "effect/Function";
import type { ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test } from "vitest";

import { registerSettings } from "../src/settings-form.tsx";
import { fakeConsole } from "../src/testing.ts";

type Form = Parameters<Host["configForms"]["register"]>[1];
interface Close {
  readonly requestCloseSettings?: () => void;
}

/** The form of a worker that needs a connection, with its Open Connections button on screen. */
const mount = async (close: Close) => {
  const forms: Form[] = [];
  const happened: string[] = [];
  const host: Host = {
    components: {},
    configForms: {
      register: (_, component) => {
        forms.push(component);
        return constVoid;
      },
    },
    functionCalls: { register: () => constVoid },
    iii: fakeConsole(() => ({ needs: ["account"] })).iii,
    pages: { register: () => constVoid },
    panels: {
      open: ({ pageId }) => {
        happened.push(`open ${pageId}`);
      },
    },
    path: "/",
    uiClasses,
    useTheme: () => "light",
  };
  registerSettings(host, "example");
  const [Settings] = forms;
  if (!Settings) {
    throw new Error("Missing settings form");
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  onTestFinished(() => {
    root.unmount();
    container.remove();
  });
  const props: ComponentProps<Form> & Close = {
    id: "example",
    onChange: constVoid,
    schema: { properties: {} },
    value: {},
    ...(close.requestCloseSettings && {
      requestCloseSettings: () => {
        happened.push("close");
        close.requestCloseSettings?.();
      },
    }),
  };
  root.render(<Settings {...props} />);
  const button = () =>
    [...container.querySelectorAll("button")].find(
      (one) => one.textContent === "Open Connections"
    );
  await expect.poll(button).toBeDefined();
  button()?.click();
  return { container, happened };
};

test("Open Connections opens the pane, then asks ADE to close Settings", async () => {
  const { container, happened } = await mount({
    requestCloseSettings: constVoid,
  });
  expect(happened).toEqual(["open connect-accounts", "close"]);
  // ADE asks about unsaved changes: whoever stays reads where Connections is.
  await expect.poll(() => container.textContent).toContain("Close Settings");
});

test("an ADE that cannot close Settings for the form leaves the hint", async () => {
  const { container, happened } = await mount({});
  expect(happened).toEqual(["open connect-accounts"]);
  await expect.poll(() => container.textContent).toContain("Close Settings");
});
