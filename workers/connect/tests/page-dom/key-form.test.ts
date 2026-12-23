// @vitest-environment happy-dom
// A key service's key form on the Connections page, rendered with React in a DOM: the key is read
// from its field through a ref and handed on, the field blanked in the same tick whatever the send
// does next, and blanked too when the tab is hidden, after a while with nothing typed, and when
// the form goes. Nothing React keeps (a component's state or props, the root's) ever reaches what
// was pasted. The kit's Button and Input are drawn here as plain elements.
import assert from "node:assert/strict";

import * as Predicate from "effect/Predicate";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test, vi } from "vitest";

import { service as gitlab } from "../../../gitlab/src/service.ts";
import { sample } from "../../ui/fixtures/sample.ts";
import type {
  AppControls,
  ControlButtonProps,
  ControlInputProps,
} from "../../ui/src/app-needed.tsx";
import { KeyForm } from "../../ui/src/key-form.tsx";
import type { KeyInput } from "../../ui/src/key-form.tsx";
import { suitesOf } from "../../ui/src/suites.ts";
import type { SuiteRow } from "../../ui/src/suites.ts";

declare global {
  // React's switch for act() outside a test library.
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const MARKER = "notes-pasted-key-41c9";

const PlainButton = ({ children, type, onClick }: ControlButtonProps) =>
  createElement("button", { onClick, type }, children);

const PlainInput = ({ id, onChange, placeholder, value }: ControlInputProps) =>
  createElement("input", { id, onChange, placeholder, value });

const controls: AppControls = { Button: PlainButton, Input: PlainInput };

const notes: SuiteRow = (() => {
  const found = suitesOf(sample.services, sample.accounts).find(
    (each) => each.id === "notes"
  );
  assert.ok(found?.keyHere, "the sample has a key service, notes");
  return found;
})();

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

/** Whether anything React keeps for the container's root, walked fiber by fiber, holds `needle`. */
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

const render = (idleMs?: number, suite = notes, startSite = "") => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const linked: KeyInput[] = [];
  const props: Parameters<typeof KeyForm>[0] = {
    controls,
    onLink: async (given: KeyInput) => {
      linked.push(given);
      await Promise.resolve();
    },
    startSite,
    suite,
  };
  if (idleMs !== undefined) {
    props.idleMs = idleMs;
  }
  act(() => {
    root.render(createElement(KeyForm, props));
  });
  let mounted = true;
  const unmount = () => {
    if (mounted) {
      mounted = false;
      act(() => {
        root.unmount();
      });
    }
  };
  onTestFinished(() => {
    unmount();
    container.remove();
  });
  const key = container.querySelector("input[type=password]");
  assert.ok(key instanceof HTMLInputElement, "the form has a masked key field");
  const submit = () => {
    const button = container.querySelector("button[type=submit]");
    assert.ok(button instanceof HTMLButtonElement);
    act(() => {
      button.click();
    });
  };
  return { container, key, linked, submit, unmount };
};

const hideTab = () => {
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
};

test("a missing Grafana address asks for it without sending the key", () => {
  const { container, linked, submit } = render(undefined, {
    ...notes,
    keyHere: { service: "grafana", site: "Your Grafana address" },
  });
  submit();
  assert.deepEqual(linked, []);
  assert.equal(
    container.querySelector('[role="alert"]')?.textContent,
    "Give your Grafana address."
  );
});

test("GitLab's form links to the token page of the address given, name and rights filled in", () => {
  const { connecting } = gitlab.service;
  assert.ok(connecting?.key_from && gitlab.service.site);
  const { container, key, linked, submit } = render(undefined, {
    ...notes,
    keyHere: {
      keyFrom: connecting.key_from,
      service: "gitlab",
      site: gitlab.service.site.name,
    },
    name: "GitLab",
  });
  assert.equal(container.querySelector("a"), null);
  assert.match(container.textContent, /Give the address first/u);
  const site = container.querySelector<HTMLInputElement>('input[id$="-site"]');
  assert.ok(site);
  act(() => {
    type(site, "https://code.example.com/groups/tools");
  });
  assert.equal(
    container.querySelector("a")?.href,
    "https://code.example.com/-/user_settings/personal_access_tokens?name=iii&scopes=api"
  );
  act(() => {
    type(key, MARKER);
  });
  submit();
  assert.deepEqual(linked, [{ key: MARKER, site: "code.example.com" }]);
});

test("another key for an account starts from the address it has", () => {
  const { connecting } = gitlab.service;
  assert.ok(connecting?.key_from);
  const { container, key, linked, submit } = render(
    undefined,
    {
      ...notes,
      keyHere: {
        keyFrom: connecting.key_from,
        service: "gitlab",
        site: "GitLab address",
      },
    },
    "code.example.com"
  );
  assert.equal(
    container.querySelector("a")?.hostname,
    "code.example.com",
    "the link is there at once"
  );
  act(() => {
    type(key, MARKER);
  });
  submit();
  assert.deepEqual(linked, [{ key: MARKER, site: "code.example.com" }]);
});

test("a sent key is handed on once, blanked in the same tick, and no fiber holds it", () => {
  const { container, key, linked, submit } = render();
  assert.equal(key.autocomplete, "off");
  act(() => {
    type(key, MARKER);
  });

  submit();

  assert.deepEqual(linked, [{ key: MARKER }]);
  assert.equal(key.value, "", "the field is blank once the key is sent");
  const { reached, walked } = fibersReach(container, MARKER);
  assert.equal(reached, false, "React's tree holds the key");
  assert.ok(walked > 50, `the walk went through React's tree (${walked})`);
});

test("a pasted key is blanked when the tab is hidden, and no fiber holds it", () => {
  const { container, key, linked } = render();
  act(() => {
    type(key, MARKER);
  });

  hideTab();

  assert.equal(key.value, "");
  assert.equal(fibersReach(container, MARKER).reached, false);
  assert.deepEqual(linked, []);
});

test("a pasted key left with nothing typed is blanked after a while", async () => {
  const { key } = render(50);
  act(() => {
    type(key, MARKER);
  });
  assert.equal(key.value, MARKER, "blanked at once");
  await vi.waitFor(() => {
    assert.equal(key.value, "");
  });
});

test("a send after the page blanked the key asks for it again and sends nothing", () => {
  const { container, key, linked, submit } = render();
  act(() => {
    type(key, MARKER);
  });
  hideTab();

  submit();

  assert.deepEqual(linked, []);
  assert.equal(
    container.querySelector("[role=alert]")?.textContent,
    "The key was cleared for safety. Paste it again."
  );
  act(() => {
    type(key, MARKER);
  });
  submit();
  assert.deepEqual(linked, [{ key: MARKER }]);
});

test("the key is blanked when the form goes", () => {
  const { key, unmount } = render();
  act(() => {
    type(key, MARKER);
  });
  unmount();
  assert.equal(key.value, "");
});

test("a send with nothing pasted asks for the key and sends nothing", async () => {
  const { container, key, linked, submit } = render();
  act(() => {
    type(key, MARKER);
  });
  submit();
  assert.deepEqual(linked, [{ key: MARKER }]);
  // The first send settles, and the form takes a submit again.
  await act(async () => {
    await Promise.resolve();
  });

  submit();

  assert.deepEqual(linked, [{ key: MARKER }], "nothing more was sent");
  assert.equal(
    container.querySelector("[role=alert]")?.textContent,
    `Paste the ${notes.name} key.`
  );
});
