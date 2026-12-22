// @vitest-environment happy-dom
// Every form on the Connections page that sends a credential, drawn with the kit's own controls
// in a DOM: from the click until connect answers, the form is inert, so a double click sends one
// paste once; and a file is taken from its field, which is empty from the moment it is sent.
import assert from "node:assert/strict";

import * as Predicate from "effect/Predicate";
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
import {
  PANE_CHECK_MS,
  PaneContext,
  UNSEEN_PANE_IDLE_MS,
} from "../../ui/src/pane-visible.ts";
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
  const unmount = () => {
    act(() => {
      root.render(null);
    });
  };
  return { button, click, container, unmount };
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
  const clientName = container.querySelector(
    'input[placeholder="For example, personal or work"]'
  );
  const clientId = container.querySelector(
    'input[placeholder="The app\'s client ID"]'
  );
  assert.ok(clientName instanceof HTMLInputElement);
  assert.ok(clientId instanceof HTMLInputElement);
  const secret = masked(container);
  act(() => {
    type(clientName, "Work");
    type(clientId, "zd-app");
    type(secret, MARKER);
  });

  click();
  act(() => {
    type(secret, MARKER);
  });
  click();

  assert.deepEqual(saved, [
    { clientId: "zd-app", name: "Work", secret: MARKER },
  ]);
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

/** Whether anything React keeps for the container's root, walked fiber by fiber, holds `needle`. */
const fibersReach = (container: HTMLElement, needle: string) => {
  const root = Object.entries(container).find(([key]) =>
    key.startsWith("__reactContainer$")
  );
  assert.ok(root !== undefined, "the container carries its root fiber");
  const left: unknown[] = [root[1]];
  const seen = new Set<object>();
  for (let value = left.pop(); left.length > 0 || value !== undefined;) {
    if (Predicate.isString(value) && value.includes(needle)) {
      return true;
    }
    if (
      Predicate.isObjectKeyword(value) &&
      !(value instanceof Node) &&
      !seen.has(value)
    ) {
      seen.add(value);
      for (const part of Object.values(value)) {
        left.push(part);
      }
    }
    value = left.pop();
  }
  return false;
};

const fileInput: InputRow = {
  given: false,
  kind: "file",
  label: "the client certificate",
  name: "certificate",
  once: false,
  service: "notes",
  serviceName: "Notes",
};

/** A file whose bytes take as long as the test says. */
class SlowFile extends File {
  readonly arrived = Promise.withResolvers<ArrayBuffer>();

  override async arrayBuffer(): Promise<ArrayBuffer> {
    return await this.arrived.promise;
  }
}

const choose = (picker: HTMLInputElement, file: File) => {
  const chosen = new DataTransfer();
  chosen.items.add(file);
  picker.files = chosen.files;
  act(() => {
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });
};

const picker = (container: HTMLElement) => {
  const found = container.querySelector("input[type=file]");
  assert.ok(found instanceof HTMLInputElement, "the form has a file field");
  return found;
};

test("a key form drawn again while the page's send of that key is pending sends nothing", () => {
  const linked: KeyInput[] = [];
  const { button, click, container } = mount(
    createElement(KeyForm, {
      controls: KIT_CONTROLS,
      onLink: async (given: KeyInput) => {
        linked.push(given);
        await unanswered();
      },
      pending: true,
      suite: suite("notes"),
    })
  );
  const key = masked(container);
  act(() => {
    type(key, MARKER);
  });

  click();

  assert.deepEqual(linked, []);
  assert.equal(button.disabled, true, "inert while the page's send is pending");
});

test("a file read that ends after the form went hands nothing on", async () => {
  const given: InputValue[] = [];
  const { click, container, unmount } = mount(
    createElement(InputForm, {
      input: fileInput,
      onGive: async (value: InputValue) => {
        given.push(value);
        await unanswered();
      },
    })
  );
  const slow = new SlowFile(["cert-bytes"], "cert.pem");
  const field = picker(container);
  choose(field, slow);

  click();
  assert.equal(
    field.disabled,
    true,
    "no other file is picked while one is read"
  );
  unmount();
  slow.arrived.resolve(new TextEncoder().encode("cert-bytes").buffer);
  await act(async () => {
    await slow.arrived.promise;
  });

  assert.deepEqual(
    given,
    [],
    "the read ended after the form went: nothing is given"
  );
});

test("a chosen file is let go when the page's pane is hidden", () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  let paneShown = true;
  const pane = { canTell: true, shown: () => paneShown };
  const { container } = mount(
    createElement(
      PaneContext,
      { value: pane },
      createElement(InputForm, {
        input: fileInput,
        onGive: async () => {
          await unanswered();
        },
      })
    )
  );
  const field = picker(container);
  choose(field, new File(["cert-bytes"], "cert.pem"));
  assert.equal(field.files?.length, 1, "the file is chosen");

  paneShown = false;
  act(() => {
    vi.advanceTimersByTime(PANE_CHECK_MS);
  });

  assert.equal(field.value, "");
  assert.equal(field.files?.length ?? 0, 0, "the field holds no file");
});

const textInput: InputRow = {
  ...fileInput,
  kind: "text",
  label: "the token",
  name: "token",
};

test("a text given for an input is taken from its field as typed, sent once, and never React's", () => {
  const given: InputValue[] = [];
  const { button, click, container } = mount(
    createElement(InputForm, {
      input: textInput,
      onGive: async (value: InputValue) => {
        given.push(value);
        await unanswered();
      },
    })
  );
  const field = masked(container);
  click();
  assert.deepEqual(given, [], "nothing typed, nothing sent");
  assert.match(container.textContent ?? "", /Type or paste it first/u);

  const typed = ` ${MARKER} `;
  act(() => {
    type(field, typed);
  });
  assert.equal(fibersReach(container, MARKER), false, "React holds the text");
  click();
  click();
  assert.equal(field.value, "", "the field is blank once it is sent");
  assert.deepEqual(given, [{ text: typed }]);
  assert.equal(button.disabled, true, "inert until connect answers");
  assert.equal(fibersReach(container, MARKER), false, "React holds the text");
});

test("a text typed for an input is blanked when the page's pane is hidden, and asked for again", () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  let paneShown = true;
  const { click, container } = mount(
    createElement(
      PaneContext,
      { value: { canTell: true, shown: () => paneShown } },
      createElement(InputForm, {
        input: textInput,
        onGive: () => assert.fail("nothing is sent"),
      })
    )
  );
  const field = masked(container);
  act(() => {
    type(field, MARKER);
  });
  paneShown = false;
  act(() => {
    vi.advanceTimersByTime(PANE_CHECK_MS);
  });
  assert.equal(field.value, "");
  click();
  assert.match(container.textContent ?? "", /cleared for safety/u);
});

test("a text typed where the page cannot tell its pane is shown is blanked after seconds, as a key is", () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { container } = mount(
    createElement(
      PaneContext,
      { value: { canTell: false, shown: () => true } },
      createElement(InputForm, {
        input: textInput,
        onGive: () => assert.fail("nothing is sent"),
      })
    )
  );
  const field = masked(container);
  act(() => {
    type(field, MARKER);
  });
  act(() => {
    vi.advanceTimersByTime(UNSEEN_PANE_IDLE_MS);
  });
  assert.equal(field.value, "");
});

test("no field, label or button of an input shows where it is kept", () => {
  const { container } = mount(
    createElement(InputForm, {
      input: textInput,
      onGive: () => assert.fail("nothing is sent"),
    })
  );
  assert.doesNotMatch(container.innerHTML, /INPUT__|secret:\/\//u);
});
