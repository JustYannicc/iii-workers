// @vitest-environment happy-dom
// The OAuth app form on the Connections page, rendered with React in a DOM: the client secret is
// read from its field once and the field blanked in the same tick, whether the form refuses, saves
// or goes because the app was set in another tab, and nothing React keeps (a component's state or
// props, the root's) ever reaches what was pasted. The console's Button and Input are drawn here as
// plain elements; the secret's field is the form's own.
import assert from "node:assert/strict";

import type {
  ButtonProps,
  InputProps,
  Button as ConsoleButton,
  Input as ConsoleInput,
} from "@iii-dev/console-ui";
import * as Predicate from "effect/Predicate";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test, vi } from "vitest";

import { sample } from "../../ui/fixtures/sample.ts";
import { AppNeeded } from "../../ui/src/app-needed.tsx";
import type { AppControls, AppInput } from "../../ui/src/app-needed.tsx";
import { suitesOf } from "../../ui/src/suites.ts";
import type { SuiteRow } from "../../ui/src/suites.ts";

declare global {
  // React's switch for act() outside a test library.
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const MARKER = "zd-pasted-secret-7f3a";

const PlainButton = ({ children, type, onClick }: ButtonProps) =>
  createElement("button", { onClick, type }, children);

const PlainInput = ({ id, onChange, placeholder, value }: InputProps) =>
  createElement("input", {
    id,
    onChange: (event: { readonly currentTarget: HTMLInputElement }) => {
      onChange(event.currentTarget.value);
    },
    placeholder,
    value,
  });

const controls: AppControls = {
  Button: PlainButton satisfies typeof ConsoleButton,
  Input: PlainInput satisfies typeof ConsoleInput,
};

const zendesk = (() => {
  const found = suitesOf(sample.services, sample.accounts).find(
    (each) => each.id === "zendesk"
  );
  assert.ok(found, "the sample has a zendesk suite");
  return found;
})();

/** The suite while the instance has no app for it. */
const needing: SuiteRow = {
  ...zendesk,
  needsApp: { redirect: "https://engine.example.com:3111/connect/callback" },
};

/** The same suite once its app is set (here, or in another tab). */
const { needsApp: _given, ...served } = needing;

/** Types into a field as a person does: the browser's own setter, then the input event. */
const type = (field: HTMLInputElement, text: string) => {
  // React watches a field's own `value`; the prototype's setter is the one typing goes through.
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

/** What React keeps for a root: the fiber tree, from its container's key, with every fiber's state, props and alternate. */
const fibersReach = (container: HTMLElement, needle: string) => {
  const root = Object.entries(container).find(([key]) =>
    key.startsWith("__reactContainer$")
  );
  assert.ok(root !== undefined, "the container carries its root fiber");
  const left: unknown[] = [root[1]];
  const seen = new Set<object>();
  let walked = 0;
  for (let value = left.pop(); left.length > 0 || value !== undefined;) {
    if (Predicate.isString(value) && value.includes(needle)) {
      return { reached: true, walked };
    }
    // A DOM node is the page, asserted on its own; React's own objects are what is walked.
    if (
      Predicate.isObjectKeyword(value) &&
      !(value instanceof Node) &&
      !seen.has(value)
    ) {
      seen.add(value);
      walked += 1;
      const inside: Iterable<unknown> =
        value instanceof Map || value instanceof Set
          ? value.entries()
          : Object.values(value);
      for (const part of inside) {
        left.push(part);
      }
    }
    value = left.pop();
  }
  return { reached: false, walked };
};

const render = (suite: SuiteRow, idleMs?: number) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const saved: AppInput[] = [];
  const draw = (next: SuiteRow) => {
    const props: Parameters<typeof AppNeeded>[0] = {
      controls,
      onSave: (given: AppInput) => {
        saved.push(given);
      },
      suite: next,
    };
    if (idleMs !== undefined) {
      props.idleMs = idleMs;
    }
    act(() => {
      root.render(createElement(AppNeeded, props));
    });
  };
  draw(suite);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  const field = (label: string) => {
    const found = [...container.querySelectorAll("label")].find(
      (each) => each.textContent === label
    );
    assert.ok(found, `the form has a field labelled ${label}`);
    const input = container.querySelector(`[id="${found.htmlFor}"]`);
    assert.ok(input instanceof HTMLInputElement);
    return input;
  };
  const submit = () => {
    const button = container.querySelector("button[type=submit]");
    assert.ok(button instanceof HTMLButtonElement);
    act(() => {
      button.click();
    });
  };
  return { container, draw, field, saved, submit };
};

/** Every input in the document holds something else. */
const nowhereInTheDom = (needle: string) =>
  [...document.querySelectorAll("input")].every(
    (each) => !each.value.includes(needle)
  );

test("a refusal here blanks the pasted secret, sends nothing, and no fiber holds it", () => {
  const { container, field, saved, submit } = render(needing);
  const secret = field("Client secret");
  assert.equal(secret.type, "password");
  assert.equal(secret.autocomplete, "off");
  act(() => {
    type(secret, MARKER);
  });
  assert.equal(secret.value, MARKER, "the field took what was typed");

  submit();

  assert.equal(saved.length, 0);
  assert.match(
    container.querySelector("[role=alert]")?.textContent ?? "",
    /client ID\. Then paste the client secret again\./u
  );
  assert.equal(secret.value, "");
  assert.ok(nowhereInTheDom(MARKER));
  const { reached, walked } = fibersReach(container, MARKER);
  assert.equal(reached, false, "React's tree holds the secret");
  assert.ok(walked > 50, `the walk went through React's tree (${walked})`);
});

test("a saved app hands the secret on once and blanks the field, and no fiber holds it", () => {
  const { container, field, saved, submit } = render(needing);
  const secret = field("Client secret");
  act(() => {
    type(field("Client ID"), "zd-app");
    type(secret, MARKER);
  });

  submit();

  assert.deepEqual(saved, [{ clientId: "zd-app", secret: MARKER }]);
  assert.equal(secret.value, "");
  assert.equal(field("Client ID").value, "");
  assert.ok(nowhereInTheDom(MARKER));
  assert.equal(
    fibersReach(container, MARKER).reached,
    false,
    "React's tree holds the secret"
  );
  // The walk does find what the form still holds: the client ID it was given, until it is cleared.
  act(() => {
    type(field("Client ID"), "zd-app-typed");
  });
  assert.equal(fibersReach(container, "zd-app-typed").reached, true);
});

test("the form goes when the app is set in another tab, and takes the pasted secret with it", () => {
  const { container, draw, field, saved } = render(needing);
  const secret = field("Client secret");
  act(() => {
    type(secret, MARKER);
  });

  draw(served);

  assert.equal(container.querySelector("form"), null);
  assert.equal(secret.value, "", "the field that was shown is blank");
  assert.ok(nowhereInTheDom(MARKER));
  assert.equal(
    fibersReach(container, MARKER).reached,
    false,
    "React's tree holds the secret"
  );
  assert.equal(saved.length, 0);
});

/** The tab switched away from, as the browser tells the page. */
const hideTab = () => {
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
};

test("a pasted secret is blanked when the tab is hidden, and no fiber holds it", () => {
  const { container, field, saved } = render(needing);
  const secret = field("Client secret");
  act(() => {
    type(secret, MARKER);
  });

  hideTab();

  assert.equal(secret.value, "");
  assert.ok(nowhereInTheDom(MARKER));
  assert.equal(fibersReach(container, MARKER).reached, false);
  assert.equal(saved.length, 0);
});

test("a pasted secret left with nothing typed is blanked after a while", async () => {
  const { field } = render(needing, 50);
  const secret = field("Client secret");
  act(() => {
    type(secret, MARKER);
  });
  assert.equal(secret.value, MARKER, "blanked at once");
  await vi.waitFor(() => {
    assert.equal(secret.value, "");
  });
  assert.ok(nowhereInTheDom(MARKER));
});

test("a save after the page blanked an unsent secret asks for it again and sends nothing", () => {
  const { container, field, saved, submit } = render(needing);
  const secret = field("Client secret");
  act(() => {
    type(field("Client ID"), "zd-app");
    type(secret, MARKER);
  });
  hideTab();

  submit();

  assert.deepEqual(saved, []);
  assert.equal(
    container.querySelector("[role=alert]")?.textContent,
    "The secret was cleared for safety. Paste it again."
  );
  // Pasted again, it saves.
  act(() => {
    type(secret, MARKER);
  });
  submit();
  assert.deepEqual(saved, [{ clientId: "zd-app", secret: MARKER }]);
});

test("a save refused on the page blanks the secret, and the next save asks for it again", () => {
  const { container, field, saved, submit } = render(needing);
  act(() => {
    type(field("Client secret"), MARKER);
  });
  submit();
  act(() => {
    type(field("Client ID"), "zd-app");
  });
  submit();
  assert.deepEqual(saved, []);
  assert.equal(
    container.querySelector("[role=alert]")?.textContent,
    "The secret was cleared for safety. Paste it again."
  );
});

test("an app saved without a secret, the field never typed in, is sent as it is", () => {
  const { field, saved, submit } = render(needing);
  act(() => {
    type(field("Client ID"), "zd-app");
  });
  hideTab();
  submit();
  assert.deepEqual(saved, [{ clientId: "zd-app" }]);
});
