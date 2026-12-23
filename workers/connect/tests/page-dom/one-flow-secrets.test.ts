// @vitest-environment happy-dom
// What is pasted into the one dialog, a key and an app's secret alike: read from its field once,
// blank from then on, blank too when the tab or the page's pane is hidden, after a while with
// nothing typed and when the dialog goes, and never in anything React keeps.
import assert from "node:assert/strict";

import * as Predicate from "effect/Predicate";
import { act } from "react";
import { onTestFinished, test, vi } from "vitest";

import {
  PANE_CHECK_MS,
  UNSEEN_PANE_IDLE_MS,
} from "../../ui/src/pane-visible.ts";
import type { Pane } from "../../ui/src/pane-visible.ts";
import { IDLE_BLANK_MS } from "../../ui/src/secret-field.ts";
import type { SuiteRow } from "../../ui/src/suites.ts";
import {
  buttonIn,
  click,
  dialog,
  dialogIsOpen,
  pressIn,
  send,
  type,
} from "./flow-dom.ts";
import { drawFlow, suite } from "./flow-row.ts";

const MARKER = "pasted-secret-7f3a";

/** Whether anything React keeps for the page, walked fiber by fiber, holds `needle`. */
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
    // A DOM node is the page, asserted on its own; React's own objects are what is walked.
    if (
      Predicate.isObjectKeyword(value) &&
      !(value instanceof Node) &&
      !seen.has(value)
    ) {
      seen.add(value);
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
  return false;
};

const secretField = () => {
  const field = dialog().querySelector("input[type=password]");
  assert.ok(field instanceof HTMLInputElement, "the dialog takes a secret");
  return field;
};
const labelled = (label: string) => {
  const found = [...dialog().querySelectorAll("label")].find(
    ({ textContent }) => textContent === label
  );
  const field = dialog().querySelector(`[id="${found?.htmlFor ?? ""}"]`);
  assert.ok(field instanceof HTMLInputElement, label);
  return field;
};
const alertText = () => dialog().querySelector('[role="alert"]')?.textContent;

/** Both forms that take one: a key's, and an OAuth app's. */
const FORMS = [
  {
    button: "Connect",
    fill: () => {
      // A key is all it asks for.
    },
    id: "notes",
    of: "a key",
    sent: ({ keys }: ReturnType<typeof drawFlow>) => keys.map(({ key }) => key),
  },
  {
    button: "Save and sign in",
    fill: () => {
      type(labelled("Client ID"), "client-7");
      type(labelled("Your Zendesk subdomain"), "acme");
    },
    id: "zendesk",
    of: "an app's secret",
    sent: ({ apps }: ReturnType<typeof drawFlow>) =>
      apps.map(({ secret }) => secret),
  },
] as const;

const opened = async (id: string, pane?: Pane) => {
  const row = suite(id);
  const page = drawFlow(row, pane);
  await pressIn(page.container, `Add account for ${row.name}`);
  return page;
};

const hideTab = () => {
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
};

const fakeTimers = () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
};
const pass = (ms: number) => {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
};

test.for(FORMS)(
  "$of is handed on once however often it is sent, and React never holds it",
  async ({ button, fill, id, sent }) => {
    const page = await opened(id);
    const field = secretField();
    assert.equal(field.autocomplete, "off");
    fill();
    type(field, MARKER);
    assert.equal(fibersReach(page.container, MARKER), false, "while typed");
    // A double click: the button is off, or gone, from the first on.
    const pressed = buttonIn(dialog(), button);
    await click(pressed);
    await click(pressed);
    assert.deepEqual(sent(page), [MARKER]);
    assert.equal(field.value, "");
    assert.equal(fibersReach(page.container, MARKER), false, "once sent");
    assert.equal(document.body.innerHTML.includes(MARKER), false);
  }
);

test.for(FORMS)(
  "$of is blanked when the tab is hidden, and asked for again before anything is sent",
  async ({ button, fill, id, sent }) => {
    const page = await opened(id);
    fill();
    type(secretField(), MARKER);
    hideTab();
    assert.equal(secretField().value, "");
    await send(button);
    assert.deepEqual(sent(page), []);
    assert.equal(alertText(), "It was cleared for safety. Paste it again.");
    type(secretField(), MARKER);
    await send(button);
    assert.deepEqual(sent(page), [MARKER]);
  }
);

test.for(FORMS)(
  "$of left with nothing typed is blanked after a while",
  async ({ id }) => {
    await opened(id);
    fakeTimers();
    type(secretField(), MARKER);
    pass(IDLE_BLANK_MS - 1);
    assert.equal(secretField().value, MARKER);
    pass(1);
    assert.equal(secretField().value, "");
  }
);

test.for(FORMS)(
  "$of is blanked after seconds where the page cannot tell that its pane is shown",
  async ({ id }) => {
    await opened(id, { canTell: false, shown: () => true });
    fakeTimers();
    type(secretField(), MARKER);
    pass(UNSEEN_PANE_IDLE_MS);
    assert.equal(secretField().value, "");
  }
);

test.for(FORMS)(
  "$of is blanked when the page's pane is hidden",
  async ({ id }) => {
    fakeTimers();
    let shown = true;
    await opened(id, { canTell: true, shown: () => shown });
    type(secretField(), MARKER);
    shown = false;
    pass(PANE_CHECK_MS);
    assert.equal(secretField().value, "");
  }
);

test.for(FORMS)(
  "$of goes with its dialog: opened again at once, the field is empty",
  async ({ id }) => {
    const page = await opened(id);
    const field = secretField();
    type(field, MARKER);
    await pressIn(dialog(), "Cancel");
    assert.equal(field.value, "");
    await pressIn(page.container, `Add account for ${suite(id).name}`);
    assert.equal(secretField().value, "");
  }
);

test("a key is asked for before anything is sent, and an address it belongs to first", async () => {
  const notes = suite("notes");
  const page = await opened("notes");
  await send("Connect");
  assert.equal(alertText(), "Paste the Key.");
  assert.deepEqual(page.keys, []);
  await pressIn(dialog(), "Cancel");
  page.render({
    suite: {
      ...notes,
      keyHere: { service: "notes", site: "Your Notes address" },
    },
  });
  await pressIn(page.container, "Add account for Notes");
  assert.equal(labelled("Your Notes address").required, true);
});

test.for([
  "That doesn't look like a key for Notes. To try again, paste the key again.",
  "Notes refused the key (HTTP 401).",
])(
  "a refused key keeps its form, and says to paste it again once: %s",
  async (problem) => {
    const page = await opened("notes");
    type(secretField(), MARKER);
    await send("Connect");
    page.render({ problem });
    assert.equal(alertText()?.startsWith(problem), true);
    assert.equal(alertText()?.match(/paste the key again/giu)?.length, 1);
    assert.equal(secretField().value, "");
  }
);

test("an app is saved without a secret when none was typed, and its name follows the allowed characters", async () => {
  const page = await opened("zendesk");
  type(labelled("Client ID"), "client-7");
  type(labelled("Your Zendesk subdomain"), "acme");
  hideTab();
  await send("Save and sign in");
  assert.deepEqual(page.apps, [
    { clientId: "client-7", name: "Zendesk app", site: "acme" },
  ]);
});

test("an app given in another tab closes the form, and takes the pasted secret with it", async () => {
  const page = await opened("zendesk");
  const field = secretField();
  type(field, MARKER);
  const { needsApp, ...zendesk } = suite("zendesk");
  assert.ok(needsApp);
  const given: SuiteRow = {
    ...zendesk,
    clients: [
      {
        accounts: [],
        clientId: "other",
        isDefault: true,
        name: "Other",
        redirects: needsApp,
        ref: "other",
        secretSet: true,
        usable: true,
      },
    ],
  };
  page.render({ suite: given });
  assert.ok(dialogIsOpen());
  assert.equal(dialog().querySelector("input[type=password]"), null);
  assert.equal(field.value, "");
  assert.equal(fibersReach(page.container, MARKER), false);
  assert.deepEqual(page.apps, []);
});

test("an account whose app lost its secret opens that app's form, which gives the secret and nothing else", async () => {
  const google = suite("google");
  const [app] = google.clients ?? [];
  const [account] = google.accounts;
  assert.ok(app && account);
  const page = drawFlow({
    ...google,
    accounts: [
      {
        ...account,
        needsPerson: false,
        proof: "refused",
        trouble: "app_secret_missing",
      },
    ],
    clients: [app],
  });
  const line = page.container.querySelector("li");
  assert.ok(line);
  assert.doesNotMatch(line.textContent, /Sign in again/u);
  const button = [...line.querySelectorAll("button")].find(
    ({ textContent }) => textContent === "Give the secret"
  );
  assert.ok(button);
  await click(button);
  type(secretField(), MARKER);
  await send("Save");
  assert.deepEqual(
    page.apps.map(({ clientRef, secret }) => ({ clientRef, secret })),
    [{ clientRef: app.ref, secret: MARKER }]
  );
  assert.deepEqual(page.starts, []);
});
