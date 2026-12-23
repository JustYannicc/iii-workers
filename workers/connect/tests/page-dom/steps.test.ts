// @vitest-environment happy-dom
// The row of a service whose own worker signs it in (step-row.tsx), as the person sees it: one
// status at a time in their terms, accounts by who they are, a QR code or a code only while it
// works, fields nothing in React holds, a tab that opens in the Browser panel, and none of the words
// for how the sign-in is built.
import assert from "node:assert/strict";

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test } from "vitest";

import { StepServiceRow } from "../../ui/src/step-row.tsx";
import { IDLE } from "../../ui/src/steps.ts";
import type { Phase, StepActions, StepRow } from "../../ui/src/steps.ts";
import { chat, several as severalNumbers } from "../service-answers.ts";

declare global {
  // React's switch for act() outside a test library.
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const ROW: StepRow = {
  accounts: [],
  accounts_kept: "several",
  id: "chat-bridge-chat",
  name: "Chat",
  reach: "running",
  worker: "chat-bridge",
};

const SOON = new Date(Date.now() + 60_000).toISOString();
const PAST = new Date(Date.now() - 1000).toISOString();

/** Words for how a sign-in is built, or who builds it: none may reach the person. */
const INTERNAL = /bridge|matrix|\bworker\b|\bsteps?\b|sign_in|chat-bridge/iu;

const recorder = () => {
  const seen: unknown[][] = [];
  const record =
    (name: string) =>
    (...args: unknown[]) => {
      seen.push([name, ...args]);
    };
  const actions: StepActions = {
    answer: record("answer"),
    cancel: record("cancel"),
    forget: record("forget"),
    instead: record("instead"),
    openTab: record("openTab"),
    rename: record("rename"),
    retry: record("retry"),
    start: record("start"),
  };
  return { actions, seen };
};

const draw = (
  row: StepRow,
  phase: Phase,
  problems: Readonly<Record<string, string>> = {}
) => {
  const { actions, seen } = recorder();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      createElement(StepServiceRow, { actions, phase, problems, row })
    );
  });
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  const press = (name: string) => {
    const found = [...container.querySelectorAll("button")].find(
      (each) =>
        each.getAttribute("aria-label") === name ||
        each.textContent?.trim() === name
    );
    assert.ok(found, `it has ${name}`);
    act(() => {
      found.click();
    });
  };
  const text = container.textContent ?? "";
  return { container, press, seen, text };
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
  act(() => {
    native.set?.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

/** The open sheet, wherever its portal put it: its one field, its text, and its submit. */
const sheet = () => {
  const form = document.querySelector("form");
  assert.ok(form, "a sheet is open");
  const field = form.querySelector("input");
  assert.ok(field instanceof HTMLInputElement, "the sheet has its field");
  const submit = (as: string) => {
    const button = [...form.querySelectorAll("button")].find(
      (each) => each.textContent?.trim() === as
    );
    assert.ok(button, `the sheet has ${as}`);
    act(() => {
      button.click();
    });
  };
  return { field, form, submit, text: () => form.textContent ?? "" };
};

test("not connected: says so, offers Connect, which starts at once, and names nothing internal", () => {
  const { press, seen, text } = draw(ROW, IDLE);
  assert.match(text, /Not connected/u);
  assert.doesNotMatch(text, INTERNAL);
  press("Connect Chat");
  assert.equal(document.querySelector("form"), null);
  assert.deepEqual(seen, [["start"]]);
});

test("Add another starts a new account at once, naming none", () => {
  const row: StepRow = {
    ...ROW,
    accounts: [
      { account: "main", name: "+41 79 000 00 01", status: "connected" },
    ],
  };
  const { press, seen } = draw(row, IDLE);
  press("Add another Chat account");
  assert.equal(document.querySelector("form"), null);
  assert.deepEqual(seen, [["start"]]);
});

test("a named account is titled by its name with who it is under it; Rename sends the name the person typed", () => {
  const row: StepRow = {
    ...ROW,
    accounts: [
      {
        account: "work",
        name: "+41 79 000 00 01",
        status: "connected",
        title: "work",
      },
    ],
  };
  const { container, press, seen } = draw(row, IDLE);
  const line = container.querySelector("ul > li");
  assert.ok(line);
  const title = line.querySelector("span span");
  assert.equal(title?.textContent, "work");
  assert.match(line.textContent ?? "", /\+41 79 000 00 01/u);
  press("Rename work at Chat");
  const renaming = sheet();
  assert.equal(renaming.field.value, "work");
  renaming.submit("Rename");
  assert.match(renaming.text(), /It has that name already\./u);
  type(renaming.field, "  Work phone  ");
  renaming.submit("Rename");
  // Rename changes only the name shown; the account it names stays work.
  assert.deepEqual(seen, [["rename", "work", "Work phone"]]);
});

test("an account not yet named is titled by who it is and offers Rename", () => {
  const row: StepRow = {
    ...ROW,
    accounts: [
      { account: "account-2", name: "+41 79 000 00 02", status: "connected" },
    ],
  };
  const { container, press, seen } = draw(row, IDLE);
  const title = container.querySelector("ul > li span span");
  assert.equal(title?.textContent, "+41 79 000 00 02");
  assert.equal(container.textContent?.includes("account-2"), false);
  press("Rename +41 79 000 00 02 at Chat");
  const naming = sheet();
  assert.equal(naming.field.value, "");
  type(naming.field, "personal");
  naming.submit("Rename");
  assert.deepEqual(seen, [["rename", "account-2", "personal"]]);
});

test("waiting for the person: the QR code while it works, what to do, how long it lasts, another way, and Cancel", () => {
  const phase: Phase = {
    account: "main",
    data: "QR-PLANTED-dom",
    expiresAt: SOON,
    instead: { input: { use: "code" }, label: "Use a code instead" },
    kind: "qr",
    signInId: "si-1",
  };
  const { container, press, seen, text } = draw(ROW, phase);
  assert.match(text, /Waiting for you/u);
  assert.match(text, /Scan this QR code with Chat on your phone\./u);
  assert.match(text, /Works for \d+ more seconds\./u);
  assert.ok(container.querySelector("figure canvas"));
  assert.equal(
    container.querySelector("figcaption")?.textContent,
    "QR code to sign in to Chat"
  );
  // Drawn, never written: the code is not in the page's text or attributes.
  assert.equal(container.innerHTML.includes("QR-PLANTED-dom"), false);
  assert.doesNotMatch(text, INTERNAL);
  press("Use a code instead");
  press("Cancel signing in to Chat");
  assert.deepEqual(seen, [["instead", { use: "code" }], ["cancel"]]);
});

test("a QR code that cannot be drawn is said in words, and the row and its other way stay", () => {
  const phase: Phase = {
    account: "main",
    data: "€".repeat(2048),
    expiresAt: SOON,
    instead: { input: { use: "code" }, label: "Use a code instead" },
    kind: "qr",
    signInId: "si-1",
  };
  const { container, press, seen, text } = draw(ROW, phase);
  assert.match(text, /This QR code can't be shown here\./u);
  assert.equal(container.innerHTML.includes("€€€"), false);
  press("Use a code instead");
  assert.deepEqual(seen, [["instead", { use: "code" }]]);
});

test("a code that ran out is no longer shown; the row says a new one is coming", () => {
  const { container, text } = draw(ROW, {
    account: "main",
    code: "AB12-CD34",
    expiresAt: PAST,
    kind: "code",
    signInId: "si-1",
  });
  assert.equal(text.includes("AB12-CD34"), false);
  assert.match(text, /This one ran out\. Waiting for a new one/u);
  assert.equal(container.querySelector("canvas"), null);
});

test("fields asked are read once on Continue and blanked; an empty one is asked for again", () => {
  const { container, press, seen } = draw(ROW, {
    account: "main",
    fields: [
      { kind: "phone", label: "Phone number", name: "phone" },
      { kind: "password", label: "Two-step password", name: "password" },
    ],
    kind: "ask",
    signInId: "si-1",
  });
  const phone = container.querySelector<HTMLInputElement>(
    'input[name="phone"]'
  );
  const password = container.querySelector<HTMLInputElement>(
    'input[name="password"]'
  );
  assert.ok(phone && password);
  assert.equal(phone.type, "tel");
  assert.equal(password.type, "password");
  assert.match(container.textContent ?? "", /Chat needs this to continue\./u);
  phone.value = "+41795550199";
  press("Continue signing in to Chat");
  assert.deepEqual(seen, []);
  assert.match(container.textContent ?? "", /Fill in Two-step password/u);
  phone.value = "+41795550199";
  password.value = "pw-dom";
  press("Continue signing in to Chat");
  assert.deepEqual(seen, [
    ["answer", { password: "pw-dom", phone: "+41795550199" }],
  ]);
  assert.equal(password.value, "");
  assert.equal(phone.value, "");
});

test("a tab of iii's browser opens in the Browser panel as the step names it, and again on demand", () => {
  const { press, seen, text } = draw(ROW, {
    account: "main",
    kind: "browser",
    signInId: "si-1",
    tab: "tab-sign-in",
  });
  assert.match(text, /Sign in to Chat in the Browser panel/u);
  press("Open the Browser panel");
  assert.deepEqual(seen, [
    ["openTab", "tab-sign-in"],
    ["openTab", "tab-sign-in"],
  ]);
});

test("accounts by who they are: connected as, or needing sign-in with the reason, each with its buttons", () => {
  const row: StepRow = {
    ...ROW,
    accounts: [
      { account: "main", name: "+41 79 000 00 01", status: "connected" },
      {
        account: "account-2",
        name: "+41 79 000 00 02",
        reason: "Chat signed this account out. Sign in again.",
        status: "needs_sign_in",
      },
    ],
  };
  const { container, press, seen, text } = draw(row, IDLE);
  assert.match(text, /\+41 79 000 00 01/u);
  assert.match(text, /\+41 79 000 00 02Needs sign-in/u);
  assert.match(text, /Chat signed this account out\. Sign in again\./u);
  assert.equal(text.includes("account-2"), false);
  assert.doesNotMatch(text, INTERNAL);
  // A live login is never replaced: no "Sign in again" on the connected account.
  assert.equal(
    [...container.querySelectorAll("button")].some(
      (button) =>
        button.getAttribute("aria-label") === "Sign +41 79 000 00 01 in again"
    ),
    false
  );
  press("Sign +41 79 000 00 02 in again");
  press("Remove +41 79 000 00 01");
  assert.deepEqual(seen, [
    ["start", "account-2"],
    ["forget", "main"],
  ]);
});

test("a removal its worker did not answer keeps the account and says why, with Try again as its one way on", () => {
  const row: StepRow = {
    ...ROW,
    accounts: [
      { account: "main", name: "+41 79 000 00 01", status: "connected" },
    ],
  };
  for (const [reach, why] of [
    [
      "running",
      "Chat did not answer the sign-out, so it may still be signed in on this machine. Try again.",
    ],
    [
      "not_running",
      "Chat is not running here, so the sign-out did not get an answer and it may still be signed in on this machine. Try again once it runs.",
    ],
  ] as const) {
    const { press, seen, text } = draw({ ...row, reach }, IDLE, { main: why });
    assert.match(text, /may still be signed in on this machine/u);
    assert.doesNotMatch(text, /anyway/iu);
    press("Try removing +41 79 000 00 01 again");
    assert.deepEqual(seen, [["forget", "main", true]]);
  }
});

test("why it stopped, or that another page has it, or that it could not be reached: each with its one button", () => {
  const elsewhere = draw(ROW, {
    kind: "elsewhere",
    why: "Chat is being signed in on another page.",
  });
  elsewhere.press("Start here instead");
  assert.deepEqual(elsewhere.seen, [["start", undefined, true]]);
  const away = draw(ROW, {
    account: "main",
    kind: "away",
    signInId: "si-1",
    why: "Chat did not answer, so nothing changed. Try again.",
  });
  assert.match(away.text, /did not answer/u);
  away.press("Try again");
  away.press("Cancel signing in to Chat");
  assert.deepEqual(away.seen, [["retry"], ["cancel"]]);
  const stopped = draw(ROW, {
    kind: "stopped",
    why: "This sign-in has ended. Start again.",
  });
  assert.match(stopped.text, /This sign-in has ended/u);
  stopped.press("Connect Chat");
});

test("a service that is not running here says so and offers no sign-in", () => {
  const { container, text } = draw({ ...ROW, reach: "not_running" }, IDLE);
  assert.match(text, /can't be signed in right now: it isn't running here/u);
  assert.equal(container.querySelectorAll("button").length, 0);
});

test("a connected account whose worker went says Can't check, who it was, and offers no sign-in", () => {
  const row: StepRow = {
    ...ROW,
    accounts: [
      { account: "main", name: "+41 79 000 00 01", status: "connected" },
    ],
    reach: "not_running",
  };
  const { container, text } = draw(row, IDLE);
  assert.match(
    text,
    /Was connected as \+41 79 000 00 01\. Chat isn't running on this machine right now\./u
  );
  assert.match(text, /Can't check/u);
  assert.doesNotMatch(text, /Connected as|Connected(?! )/u);
  assert.doesNotMatch(text, INTERNAL);
  const labels = [...container.querySelectorAll("button")].map(
    (button) => button.textContent
  );
  // Naming it reaches nothing but the page, so it is offered while its worker is away.
  assert.deepEqual(labels, ["Rename", "Remove"]);
});

test("a row the engine could not check says so, never connected and never gone", () => {
  const row: StepRow = {
    ...ROW,
    accounts: [
      { account: "main", name: "+41 79 000 00 01", status: "connected" },
    ],
    reach: "unknown",
  };
  const checked = draw(row, IDLE);
  assert.match(
    checked.text,
    /Was connected as \+41 79 000 00 01\. Couldn't check Chat just now\./u
  );
  assert.match(checked.text, /Can't check/u);
  assert.doesNotMatch(checked.text, /Connected as/u);
  const empty = draw({ ...ROW, reach: "unknown" }, IDLE);
  assert.match(
    empty.text,
    /Couldn't check whether Chat can be signed in right now\./u
  );
  assert.match(empty.text, /Can't check/u);
  assert.equal(empty.container.querySelectorAll("button").length, 0);
});

test("an account without a name to show is the network's account, its badge alone saying its state, never an id", () => {
  const row: StepRow = {
    ...ROW,
    accounts: [{ account: "main", name: "", status: "connected" }],
  };
  const { press, seen, text } = draw(row, IDLE);
  assert.match(text, /Chat account/u);
  // "Connected" is said once, by the badge, not again as the account's title.
  assert.equal(text.match(/Connected/gu)?.length, 2);
  assert.equal(text.includes("main"), false);
  press("Remove Chat account");
  assert.deepEqual(seen, [["forget", "main"]]);
});

test("a network that keeps one account offers no other while one is there; one that keeps several does", () => {
  const row: StepRow = {
    ...ROW,
    accounts: [
      { account: "main", name: "+41 79 000 00 01", status: "connected" },
    ],
  };
  const one = draw({ ...row, accounts_kept: "one" }, IDLE);
  const limit = "Chat takes one account on this machine for now.";
  assert.ok(one.text.includes(limit));
  assert.doesNotMatch(one.text, /Add another Chat account/u);
  const several = draw(row, IDLE);
  assert.ok(!several.text.includes(limit));
  several.press("Add another Chat account");
  assert.deepEqual(several.seen, [["start"]]);
  // With none there yet, one is offered either way.
  const empty = draw({ ...ROW, accounts_kept: "one" }, IDLE);
  assert.ok(!empty.text.includes(limit));
  empty.press("Connect Chat");
});

test("a row its worker says cannot start offers no start and says why before anything is pressed", () => {
  const why = "Chat's browser sign-in isn't available on this machine.";
  const empty = draw({ ...ROW, unavailable: why }, IDLE);
  assert.ok(empty.text.includes(why), empty.text);
  assert.equal(
    [...empty.container.querySelectorAll("button")].some((each) =>
      /Connect Chat|Add another/u.test(each.textContent ?? "")
    ),
    false
  );
  const kept = draw(
    {
      ...ROW,
      accounts: [
        { account: "main", name: "+41 79 000 00 01", status: "needs_sign_in" },
      ],
      unavailable: why,
    },
    IDLE
  );
  assert.ok(kept.text.includes(why), kept.text);
  assert.equal(
    [...kept.container.querySelectorAll("button")].some((each) =>
      /Reconnect|Sign in again|Add another/u.test(each.textContent ?? "")
    ),
    false
  );
});

test("a step account's own name distinguishes its Remove and Rename controls", () => {
  const { container } = draw(
    {
      ...ROW,
      accounts: [
        { account: "account-1", name: "Chat", status: "connected" },
        { account: "account-2", name: "Chat 2", status: "connected" },
        {
          account: "account-3",
          name: "",
          display_name: "Chat 3",
          status: "connected",
        },
      ],
    },
    IDLE
  );
  for (const name of ["Chat", "Chat 2", "Chat 3"]) {
    assert.ok(container.querySelector(`[aria-label="Remove ${name}"]`));
    assert.ok(container.querySelector(`[aria-label="Rename ${name} at Chat"]`));
  }
});

test("WhatsApp offers another account only when its registration permits several", () => {
  const one = draw(chat, IDLE);
  assert.doesNotMatch(one.text, /Add another WhatsApp account/u);
  const many = draw(severalNumbers, IDLE);
  assert.match(many.text, /Add another WhatsApp account/u);
  for (const { name, title } of severalNumbers.accounts) {
    assert.ok(many.text.includes(name));
    assert.ok(
      many.container.querySelector(`[aria-label="Rename ${title} at WhatsApp"]`)
    );
  }
});

test("a chosen numeric step title is kept in the row and its actions", () => {
  const { container, press } = draw(
    {
      ...ROW,
      accounts: [
        { account: "main", name: "Chat", title: "2026", status: "connected" },
      ],
    },
    IDLE
  );
  assert.ok(container.querySelector('[aria-label="Remove 2026"]'));
  press("Rename 2026 at Chat");
  assert.equal(sheet().field.value, "2026");
});

test("an account its own part of the server signed in says when it was checked, with Check now as every row has", () => {
  const { container } = draw(
    {
      ...ROW,
      accounts: [
        {
          account: "main",
          checked_at: new Date(Date.now() - 5 * 60_000).toISOString(),
          name: "+41 79 000 00 01",
          status: "connected",
        },
      ],
    },
    IDLE
  );
  assert.match(
    container.textContent,
    /ConnectedRename.*Checked 5 minutes ago/u
  );
  assert.ok(
    container.querySelector('[aria-label="Check +41 79 000 00 01 at Chat now"]')
  );
});

/** The row of one connected account whose worker last reported so many minutes ago, if ever. */
const reported = (minutes?: number) =>
  draw(
    {
      ...ROW,
      accounts: [
        {
          account: "main",
          name: "+41 79 000 00 01",
          status: "connected",
          ...(minutes !== undefined && {
            checked_at: new Date(Date.now() - minutes * 60_000).toISOString(),
          }),
        },
      ],
    },
    IDLE
  ).text;

test("a report older than three hours says it couldn't be checked, and the account stays connected", () => {
  const recent = reported(175);
  assert.match(recent, /Connected/u);
  assert.match(recent, /Checked 2 hours ago/u);
  assert.doesNotMatch(recent, /Couldn't/u);
  for (const [minutes, ago] of [
    [245, "4 hours ago"],
    [3 * 24 * 60 + 5, "3 days ago"],
  ] as const) {
    const old = reported(minutes);
    assert.match(old, /Connected/u);
    assert.ok(
      old.includes(`Couldn't check just now. Last checked ${ago}.`),
      old
    );
    assert.doesNotMatch(old, /Needs/u);
  }
});

test("an account its worker never reported on says nothing about when it was checked", () => {
  const never = reported();
  assert.match(never, /Connected/u);
  assert.doesNotMatch(never, /Checked|checked|Couldn't/u);
});
