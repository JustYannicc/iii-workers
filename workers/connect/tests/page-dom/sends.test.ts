// @vitest-environment happy-dom
// Every form on the Connections page that sends a credential, drawn with the kit's own controls
// in a DOM: from the click until connect answers, the form is inert, so a double click sends one
// paste once; and a file is taken from its field, which is empty from the moment it is sent.
import assert from "node:assert/strict";

import { act, createElement } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test, vi } from "vitest";

import { sample } from "../../ui/fixtures/sample.ts";
import { AppNeeded } from "../../ui/src/app-needed.tsx";
import type { AppInput } from "../../ui/src/app-needed.tsx";
import { InputForm } from "../../ui/src/give.tsx";
import type { InputValue } from "../../ui/src/give.tsx";
import { KeyForm } from "../../ui/src/key-form.tsx";
import type { KeyInput } from "../../ui/src/key-form.tsx";
import { KIT_CONTROLS } from "../../ui/src/sheets.tsx";
import { suitesOf } from "../../ui/src/suites.ts";
import type { InputRow, SuiteRow } from "../../ui/src/suites.ts";

declare global {
  // React's switch for act() outside a test library.
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const MARKER = "sends-pasted-secret-2b8e";

const suite = (id: string): SuiteRow => {
  const found = suitesOf(sample.services, sample.accounts).find(
    (each) => each.id === id
  );
  assert.ok(found, `the sample has ${id}`);
  return found;
};

/** A send connect has not answered yet: it never settles, so the form stays as a call leaves it. */
const unanswered = async (): Promise<void> => {
  const { promise } = Promise.withResolvers<undefined>();
  await promise;
};

/** Types into a field as a person does: the browser's own setter, then the input event. */
const type = (field: HTMLInputElement, text: string) => {
  const native:
    | { readonly set?: (this: HTMLInputElement, next: string) => void }
    | undefined = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value"
  );
  assert.ok(native?.set, "the DOM has an input value setter");
  native.set.call(field, text);
  field.dispatchEvent(new Event("input", { bubbles: true }));
};

const mount = (element: ReactNode) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  const button = container.querySelector("button[type=submit]");
  assert.ok(button instanceof HTMLButtonElement, "the form has its button");
  const click = () => {
    act(() => {
      button.click();
    });
  };
  return { button, click, container };
};

const masked = (container: HTMLElement) => {
  const field = container.querySelector("input[type=password]");
  assert.ok(field instanceof HTMLInputElement, "the form has a masked field");
  return field;
};

test("a double click on the app form sends the secret once, and the button waits for the answer", () => {
  const saved: AppInput[] = [];
  const { button, click, container } = mount(
    createElement(AppNeeded, {
      controls: KIT_CONTROLS,
      onSave: async (given: AppInput) => {
        saved.push(given);
        await unanswered();
      },
      suite: {
        ...suite("zendesk"),
        needsApp: { redirect: "https://engine.example.com/connect/callback" },
      },
    })
  );
  const clientId = container.querySelector("input:not([type=password])");
  assert.ok(clientId instanceof HTMLInputElement);
  const secret = masked(container);
  act(() => {
    type(clientId, "zd-app");
    type(secret, MARKER);
  });

  click();
  act(() => {
    type(secret, MARKER);
  });
  click();

  assert.deepEqual(saved, [{ clientId: "zd-app", secret: MARKER }]);
  assert.equal(button.disabled, true, "inert until connect answers");
  assert.equal(secret.value, MARKER, "a second paste is not taken meanwhile");
});

test("a double click on the key form sends the key once, and its field is empty on the node", () => {
  const linked: KeyInput[] = [];
  const { button, click, container } = mount(
    createElement(KeyForm, {
      controls: KIT_CONTROLS,
      onLink: async (given: KeyInput) => {
        linked.push(given);
        await unanswered();
      },
      suite: suite("notes"),
    })
  );
  const key = masked(container);
  act(() => {
    type(key, MARKER);
  });

  click();
  click();

  assert.deepEqual(linked, [{ key: MARKER }]);
  assert.equal(key.value, "", "the field holds nothing once the key is sent");
  assert.equal(button.disabled, true, "inert until connect answers");
});

test("a file is taken from its field, which is empty from the moment it is sent", async () => {
  const given: InputValue[] = [];
  const input: InputRow = {
    given: false,
    kind: "file",
    label: "the client certificate",
    name: "certificate",
    once: false,
    service: "notes",
    serviceName: "Notes",
  };
  const { button, click, container } = mount(
    createElement(InputForm, {
      account: "main",
      field: undefined,
      input,
      onGive: async (value: InputValue) => {
        given.push(value);
        await unanswered();
      },
    })
  );
  const picker = container.querySelector("input[type=file]");
  assert.ok(picker instanceof HTMLInputElement, "the form has a file field");
  const chosen = new DataTransfer();
  chosen.items.add(new File(["cert-bytes"], "cert.pem"));
  picker.files = chosen.files;
  assert.equal(picker.files.length, 1, "the file is chosen");

  click();

  assert.equal(picker.value, "", "the field is empty once the file is sent");
  assert.equal(picker.files.length, 0, "the field holds no file");
  assert.equal(button.disabled, true, "inert until connect answers");
  // The bytes are read once and handed on; a second click while connect has not answered sends
  // nothing more.
  await vi.waitFor(() => {
    assert.equal(given.length, 1);
  });
  click();
  assert.equal(given.length, 1, "one read, one send");
  assert.ok(given[0]?.fileBase64 !== undefined, "the file's bytes went on");
});
