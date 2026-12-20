// @vitest-environment happy-dom
// The sheets that take a secret on the Connections page, drawn with the kit's own Sheet in a DOM:
// closing one blanks the pasted field at once, so reopening it during the sheet's exit transition
// brings back an empty field, and a page whose pane leaves the screen closes its sheet and blanks
// what was pasted. Asserted on the DOM nodes themselves, which a walk of React's tree leaves out.
import assert from "node:assert/strict";

import { act, createElement } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test, vi } from "vitest";

import { sample } from "../../ui/fixtures/sample.ts";
import { PANE_CHECK_MS, PaneContext } from "../../ui/src/pane-visible.ts";
import { AppSheet, KeySheet } from "../../ui/src/sheets.tsx";
import { suitesOf } from "../../ui/src/suites.ts";
import type { SuiteRow } from "../../ui/src/suites.ts";

declare global {
  // React's switch for act() outside a test library.
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const MARKER = "sheet-pasted-secret-5d1c";

const suite = (id: string): SuiteRow => {
  const found = suitesOf(sample.services, sample.accounts).find(
    (each) => each.id === id
  );
  assert.ok(found, `the sample has ${id}`);
  return found;
};

const zendesk: SuiteRow = {
  ...suite("zendesk"),
  needsApp: { redirect: "https://engine.example.com:3111/connect/callback" },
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

/** The masked field the open sheet holds, wherever its portal put it. */
const secretField = () => {
  const found = document.querySelector("input[type=password]");
  return found instanceof HTMLInputElement ? found : null;
};

const mount = (draw: () => ReactNode) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = () => {
    act(() => {
      root.render(draw());
    });
  };
  render();
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  return render;
};

test("closing the app sheet blanks the secret, and reopening it at once shows an empty field", () => {
  let open = true;
  const changes: boolean[] = [];
  const render = mount(() =>
    createElement(AppSheet, {
      onOpenChange: (next: boolean) => {
        changes.push(next);
      },
      onSave: () => {
        assert.fail("nothing is saved");
      },
      open,
      pending: false,
      problem: null,
      suite: zendesk,
    })
  );
  const pasted = secretField();
  assert.ok(pasted, "the open sheet has the secret's field");
  act(() => {
    type(pasted, MARKER);
  });
  assert.equal(pasted.value, MARKER);

  open = false;
  render();
  assert.equal(pasted.value, "", "the field that was shown is blank");

  // Reopened while the sheet would still be leaving.
  open = true;
  render();
  const again = secretField();
  assert.ok(again, "the reopened sheet has the secret's field");
  assert.equal(again.value, "");
  for (const field of document.querySelectorAll("input")) {
    assert.ok(!field.value.includes(MARKER), "no field holds what was pasted");
  }
});

test("a key sheet closes, and its key is blanked, when the page's pane is hidden", () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  let paneShown = true;
  const pane = { canTell: true, shown: () => paneShown };
  const changes: boolean[] = [];
  mount(() =>
    createElement(
      PaneContext,
      { value: pane },
      createElement(KeySheet, {
        onLink: () => {
          assert.fail("nothing is sent");
        },
        onOpenChange: (next: boolean) => {
          changes.push(next);
        },
        open: true,
        pending: false,
        problem: null,
        suite: suite("notes"),
      })
    )
  );
  const pasted = secretField();
  assert.ok(pasted, "the open sheet has the key's field");
  act(() => {
    type(pasted, MARKER);
  });

  paneShown = false;
  // The open sheet's next look at its pane.
  act(() => {
    vi.advanceTimersByTime(PANE_CHECK_MS);
  });

  assert.equal(secretField(), null, "the sheet holds no field");

  assert.equal(pasted.value, "", "the key that was pasted is blank");
  assert.deepEqual(changes, [false], "the sheet asked to be closed");
});

const REFUSALS = [
  "That doesn't look like a key for Notes. To try again, paste the key again.",
  "Notes refused the key (HTTP 401).",
];

for (const problem of REFUSALS) {
  test(`a key's refusal says to paste the key again once: ${problem}`, () => {
    mount(() =>
      createElement(KeySheet, {
        onLink: () => {
          assert.fail("nothing is sent");
        },
        onOpenChange: () => {
          // Stays open.
        },
        open: true,
        pending: false,
        problem,
        suite: suite("notes"),
      })
    );
    const text = document.body.textContent ?? "";
    assert.equal(text.match(/paste the key again/giu)?.length ?? 0, 1, text);
  });
}
