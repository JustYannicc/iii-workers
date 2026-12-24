// Draws the shared settings form as the console does: registered by a worker, given a link's field.
import type { ConfigFormProps, Host } from "@iii-dev/console-ui";
import { uiClasses } from "@iii-dev/console-ui/ui-classes";
import type { ComponentType } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { onTestFinished } from "vitest";

import { registerSettings } from "../src/settings-form.tsx";
import { fakeConsole } from "../src/testing.ts";

const unregister = () => {
  // This host is private to the test.
};

export const mountSettings = (
  container: HTMLElement,
  { schema, value }: Pick<ConfigFormProps, "schema" | "value">
) => {
  const forms: ComponentType<ConfigFormProps>[] = [];
  const host: Host = {
    components: {},
    configForms: {
      register: (_, component) => {
        forms.push(component);
        return unregister;
      },
    },
    functionCalls: { register: () => unregister },
    iii: fakeConsole((id) =>
      id.endsWith("settings-models") ? { options: [] } : { needs: [] }
    ).iii,
    pages: { register: () => unregister },
    path: "/",
    uiClasses,
    useTheme: () => "light",
  };
  registerSettings(host, "example");
  const [Form] = forms;
  if (!Form) {
    throw new Error("Missing settings form");
  }
  const root = createRoot(container);
  onTestFinished(() => {
    root.unmount();
  });
  return (focusField?: string[], id = "example") => {
    flushSync(() => {
      root.render(
        <Form
          id={id}
          schema={schema}
          value={value}
          focusField={focusField}
          onChange={() => {
            throw new Error("Focus changed the draft");
          }}
        />
      );
    });
  };
};
