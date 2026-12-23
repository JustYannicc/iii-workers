// @vitest-environment happy-dom
// A suite's sign-in where it can open in iii's browser (here.ts, sign-in-buttons.tsx): no new-tab
// mark on what opens there, a private tab beside it, why it cannot open there said once when
// connect says, and after a sign-in there was refused or ran out, the same sign-in in a new tab
// instead. A sign-in that cannot open there looks as it did before.
import assert from "node:assert/strict";

import { Button } from "console-blocks/ui/button";
import { act, createElement } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test } from "vitest";

import { sample } from "../../ui/fixtures/sample.ts";
import type { Start } from "../../ui/src/actions.ts";
import { signInExpired } from "../../ui/src/failure-words.ts";
import {
  ReadinessContext,
  afterClick,
  hereNotes,
  inBrowserOf,
  opensTab,
} from "../../ui/src/here.ts";
import type { Readiness, SignInWay } from "../../ui/src/here.ts";
import { noteOf } from "../../ui/src/look.ts";
import { OtherWays } from "../../ui/src/other-ways.tsx";
import {
  AccountSignIn,
  HereProblem,
  SignInProgress,
  NewTab,
  PrivateTab,
} from "../../ui/src/sign-in-buttons.tsx";
import { suitesOf } from "../../ui/src/suites.ts";
import type { Action, SuiteRow } from "../../ui/src/suites.ts";
import { singles } from "./logo-services.ts";

declare global {
  // React's switch for act() outside a test library.
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const WHY = "This sign-in cannot open in iii's browser on this instance.";

const suite = (id: string): SuiteRow => {
  const found = suitesOf(sample.services, sample.accounts, sample.clients).find(
    (each) => each.id === id
  );
  assert.ok(found, `the sample has ${id}`);
  return found;
};

/** A suite with nobody connected yet: its row's one action is Connect. */
const fresh = (id: string): SuiteRow => ({ ...suite(id), accounts: [] });

interface Click {
  readonly suite: string;
  readonly action: Action;
  readonly way: SignInWay | undefined;
}

const recorder = () => {
  const clicks: Click[] = [];
  const onStart: Start = (clicked, action, way) => {
    clicks.push({ action, suite: clicked.id, way });
  };
  return { clicks, onStart };
};

const draw = (readiness: Readiness, element: ReactNode) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(createElement(ReadinessContext, { value: readiness }, element));
  });
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  const button = (name: string) =>
    [...container.querySelectorAll("button")].find(
      (each) =>
        each.getAttribute("aria-label") === name ||
        each.textContent?.trim() === name
    );
  const press = (name: string) => {
    const found = button(name);
    assert.ok(found, `it has ${name}`);
    act(() => {
      found.click();
    });
  };
  return { button, container, press };
};

const READY: Readiness = new Map([["todoist", { ready: true }]]);
const NOT_READY: Readiness = new Map([["todoist", { ready: false }]]);

/** The suite's Connect as the row draws it: its mark, then the private tab beside it. */
const connectRow = (row: SuiteRow, onStart: Start) => [
  createElement(
    Button,
    {
      key: "connect",
      onClick: () => {
        onStart(row, row.connect);
      },
    },
    createElement(NewTab, { action: row.connect, suite: row }),
    `Connect ${row.name}`
  ),
  createElement(PrivateTab, {
    action: row.connect,
    key: "private",
    label: `Connect ${row.name} in a private tab`,
    onStart,
    suite: row,
  }),
];

test("a sign-in that can open in iii's browser has no new-tab mark, and a private tab beside it", () => {
  const row = fresh("todoist");
  const { clicks, onStart } = recorder();
  const { button, press } = draw(READY, connectRow(row, onStart));
  assert.equal(button("Connect Todoist")?.querySelector("svg"), null);
  press("Connect Todoist");
  press("Connect Todoist in a private tab");
  assert.deepEqual(clicks, [
    { action: row.connect, suite: "todoist", way: undefined },
    { action: row.connect, suite: "todoist", way: "private" },
  ]);
});

test("one that cannot open there looks as before: the new-tab mark, no private tab", () => {
  const row = fresh("todoist");
  for (const readiness of [NOT_READY, new Map()]) {
    const { button } = draw(readiness, connectRow(row, recorder().onStart));
    assert.ok(button("Connect Todoist")?.querySelector("svg"));
    assert.equal(button("Connect Todoist in a private tab"), undefined);
  }
});

test("an account's Reconnect goes there too, with a private tab; a page link never does", () => {
  const google = suite("google");
  const [account] = google.accounts;
  assert.ok(account?.again);
  const ready: Readiness = new Map([["google", { ready: true }]]);
  assert.equal(opensTab(ready, google, account.again), false);
  const { clicks, onStart } = recorder();
  const { press } = draw(
    ready,
    createElement(PrivateTab, {
      action: account.again,
      label: "Reconnect in a private tab",
      onStart,
      suite: google,
    })
  );
  press("Reconnect in a private tab");
  assert.deepEqual(clicks, [
    { action: account.again, suite: "google", way: "private" },
  ]);

  // A key's row takes the key in the row: nothing of it opens in iii's browser.
  const notes = suite("notes");
  assert.equal(notes.takes, "key");
  const { button } = draw(
    new Map([["notes", { ready: true }]]),
    createElement(PrivateTab, {
      action: notes.connect,
      label: "Notes in a private tab",
      onStart,
      suite: notes,
    })
  );
  assert.equal(button("Notes in a private tab"), undefined);
});

test("after a sign-in there ran out, the same sign-in in a new tab, with the new-tab mark", () => {
  const row = fresh("todoist");
  const problem = signInExpired(row.name);
  const notes = hereNotes(READY, row, problem, row.connect, true);
  assert.deepEqual(notes, { instead: row.connect, why: undefined });
  const { clicks, onStart } = recorder();
  const { button, container, press } = draw(
    READY,
    createElement(HereProblem, {
      instead: notes.instead,
      onStart,
      problem,
      suite: row,
    })
  );
  assert.ok(container.textContent?.includes(problem));
  const name = "Open the Todoist sign-in in a new tab instead";
  assert.ok(button(name)?.querySelector("svg"), "the new-tab mark");
  press(name);
  assert.deepEqual(clicks, [
    { action: row.connect, suite: "todoist", way: "tab" },
  ]);
});

test("connect's reason is said under the button; after a refusal, once, as the problem", () => {
  const row = fresh("todoist");
  const why: Readiness = new Map([["todoist", { ready: false, why: WHY }]]);
  assert.deepEqual(hereNotes(why, row, null, undefined, false), {
    instead: undefined,
    why: WHY,
  });
  assert.deepEqual(hereNotes(why, row, WHY, row.connect, true), {
    instead: row.connect,
    why: undefined,
  });
  assert.deepEqual(hereNotes(NOT_READY, row, null, undefined, false), {
    instead: undefined,
    why: undefined,
  });
  // Nothing where the row offers no sign-in.
  assert.equal(
    hereNotes(why, { ...row, notYet: "Not yet." }, null, undefined, false).why,
    undefined
  );
});

test("a problem of anything else, or one after a click that went to a tab, offers no new tab", () => {
  const row = fresh("todoist");
  const other = "Something else went wrong.";
  // Only connect's tag says a sign-in in iii's browser failed, whatever the problem's words.
  assert.equal(
    hereNotes(READY, row, signInExpired(row.name), row.connect, false).instead,
    undefined
  );
  assert.equal(
    hereNotes(READY, row, other, undefined, true).instead,
    undefined
  );
  const { container } = draw(
    READY,
    createElement(HereProblem, {
      instead: undefined,
      onStart: recorder().onStart,
      problem: other,
      suite: row,
    })
  );
  assert.equal(container.querySelector("button"), null);
});

test("every click asks for iii's browser but a new tab's; only a sign-in there opens no tab", () => {
  assert.deepEqual(inBrowserOf("here"), { private: false });
  assert.deepEqual(inBrowserOf("private"), { private: true });
  assert.equal(inBrowserOf("tab"), undefined);
  const row = fresh("todoist");
  assert.equal(opensTab(READY, row, row.connect), false);
  assert.equal(opensTab(READY, row, row.connect, "private"), false);
  assert.equal(opensTab(READY, row, row.connect, "tab"), true);
  assert.equal(
    opensTab(new Map(), row, row.connect),
    true,
    "before connect answered"
  );
});

test("the page remembers each suite's last click only while it went there", () => {
  const row = fresh("todoist");
  const once = afterClick({}, row, row.connect);
  assert.deepEqual(once, { todoist: row.connect });
  assert.deepEqual(afterClick(once, row, undefined), {});
});

test("Other ways reveals the separate rows only on demand and can close again", () => {
  const row = {
    ...fresh("todoist"),
    otherWays: [fresh("notes"), fresh("zendesk")],
  };
  const { button, container, press } = draw(
    READY,
    createElement(OtherWays, {
      children: null,
      renderWay: (way) => createElement("li", { key: way.id }, way.name),
      suite: row,
    })
  );
  assert.equal(button("Other ways")?.getAttribute("aria-expanded"), "false");
  assert.equal(container.querySelector("li"), null);
  press("Other ways");
  assert.equal(button("Other ways")?.getAttribute("aria-expanded"), "true");
  assert.deepEqual(
    [...container.querySelectorAll("li")].map((li) => li.textContent),
    ["Notes", "Zendesk"]
  );
  press("Other ways");
  assert.equal(container.querySelector("li"), null);
});

test("Reopen the sign-in takes the place of Continue and reopens only the account just used", () => {
  const row: SuiteRow = { ...fresh("todoist"), takes: "web" };
  const undo: Action = {
    input: { account: "work", service: row.id },
    kind: "sign-in",
  };
  const { clicks, onStart } = recorder();
  const { button, press } = draw(
    READY,
    createElement(SignInProgress, {
      openTab: () => assert.fail("no tab"),
      here: false,
      retry: undefined,
      onContinue: () => assert.fail("already continued"),
      onStart,
      onStopWaiting: () => assert.fail("no stop"),
      suite: row,
      undo,
    })
  );
  assert.equal(button("Continue"), undefined);
  assert.ok(button("Undo") === undefined);
  press("Reopen the sign-in");
  assert.deepEqual(clicks, [{ action: undo, suite: row.id, way: undefined }]);
});

test("a sign-in tab reports its own problems and the same row can retry or stop", () => {
  const row = fresh("todoist");
  const { clicks, onStart } = recorder();
  let stopped = "";
  const { container, press } = draw(
    READY,
    createElement(SignInProgress, {
      openTab: () => assert.fail("no tab"),
      here: false,
      onContinue: undefined,
      onStart,
      retry: row.connect,
      undo: undefined,
      suite: row,
      onStopWaiting: (suiteRow) => {
        stopped = suiteRow.id;
      },
    })
  );
  assert.match(container.textContent, /sign-in tab.*shows any problem/u);
  press("Try again");
  assert.deepEqual(clicks, [
    { action: row.connect, suite: row.id, way: "tab" },
  ]);
  press("Stop waiting");
  assert.equal(stopped, row.id);
});

test("a LinkedIn row shows why and Sign in again starts that account", () => {
  const entry = singles.find((each) => each.id === "linkedin");
  assert.ok(entry);
  const reason = "The sign-in window closed. Sign in again.";
  const [linkedin] = suitesOf(
    [{ ...entry, accounts: ["main"] }],
    [
      {
        account: "main",
        connected_at: "2026-01-01T00:00:00Z",
        default: true,
        identity: { id: "linkedin:main", name: "main" },
        labels: [],
        reason,
        scopes: [],
        service: entry.id,
        services: [entry.id],
        sign_in_url: entry.sign_in_url,
        status: "needs_sign_in",
      },
    ]
  );
  const row = linkedin?.accounts[0];
  assert.ok(linkedin && row);
  const { clicks, onStart } = recorder();
  assert.equal(noteOf(linkedin, row), reason);
  const { press } = draw(
    new Map(),
    createElement(AccountSignIn, { row, suite: linkedin, onStart })
  );
  press("Sign in again");
  assert.deepEqual(clicks, [
    {
      action: {
        input: { account: "main", again: true, service: "linkedin" },
        kind: "sign-in",
      },
      suite: "linkedin",
      way: undefined,
    },
  ]);
});

test("an account without an enabled service has no sign-in button", () => {
  const google = suite("google");
  const [account] = google.accounts;
  assert.ok(account?.again);
  const { container } = draw(
    READY,
    createElement(AccountSignIn, {
      row: { ...account, again: undefined, needsPerson: true },
      suite: google,
      onStart: () => assert.fail("nothing to renew"),
    })
  );
  assert.equal(container.querySelector("button"), null);
});
