// @vitest-environment happy-dom
// A declared service's row drawn with the kit in a DOM, as the person uses it: a key's sheet closes
// once connect took the key, a key given once included, and stays open with why when it refused;
// a copy of one name offers Replace key on its account's row and Add another account, as a copy
// per account does; a key saved before is offered as on any key row; and the
// row wears the logo its declaration names. The confirm a paste over a key kept elsewhere asks is
// iii's console's own and is not drawn here: the button, the sheet and its state are.
import assert from "node:assert/strict";

import { act, createElement, Fragment, useState } from "react";
import { createRoot } from "react-dom/client";
import { ICONS, logoOf } from "service-logos";
import { onTestFinished, test } from "vitest";

import type { Give } from "../../ui/src/actions.ts";
import type { KeyInput } from "../../ui/src/key-form.tsx";
import {
  KeyAdderView,
  KeyButton,
  useKeySheet,
} from "../../ui/src/key-sheet.tsx";
import type { KeyAdderLabel } from "../../ui/src/key-sheet.tsx";
import { nextStep, rowOffers } from "../../ui/src/next-step.ts";
import { KeySheet } from "../../ui/src/sheets.tsx";
import { SuiteLogo } from "../../ui/src/suite-logo.tsx";
import type { AccountRow, DeclaredRow, SuiteRow } from "../../ui/src/suites.ts";

declare global {
  // React's switch for act() outside a test library.
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const PASTED = "made-up-key-of-the-right-shape-0001";

const ACCOUNT: AccountRow = {
  account: "example-zone-test",
  again: { input: { service: "dns" }, kind: "sign-in" },
  details: [],
  inputs: [],
  isDefault: true,
  labels: [],
  named: false,
  needsPerson: false,
  proof: "proved",
  on: ["Cloudflare DNS"],
  turnOn: [],
  who: "example-zone.test",
};

const KEY: DeclaredRow = {
  keptElsewhere: false,
  kind: "key",
  owner: "running",
  readers: "none",
};

const row = (
  id: string,
  name: string,
  declared: DeclaredRow,
  accounts: readonly AccountRow[] = []
): SuiteRow => ({
  accounts,
  connect: { input: { service: id }, kind: "sign-in" },
  declared,
  id,
  keyHere: { service: id },
  name,
  services: [{ id, name }],
  takes: "key",
});

const cloudflare = (
  declared: Partial<DeclaredRow> = {},
  accounts = [ACCOUNT]
) => row("cloudflare-dns", "Cloudflare DNS", { ...KEY, ...declared }, accounts);

const exitNode = row("home-exit-node", "Home exit node", {
  ...KEY,
  kind: "one_time",
  logo: "tailscale",
  readers: "owner",
});

/**
 * A key's button and sheet as KeyAdder draws them. `answer` is what connect says of a send:
 * undefined when it took it, else the refusal, set before the send settles as the page's atoms set
 * it.
 */
const draw = (
  suite: SuiteRow,
  label: Exclude<KeyAdderLabel, "another">,
  answer?: string
) => {
  const sent: KeyInput[] = [];
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const Harness = () => {
    const [problem, setProblem] = useState<string | null>(null);
    const sheet = useKeySheet(suite, problem);
    // Replace key is an entry of the account's menu; every other sheet has a button of its own.
    const opener =
      label === "replace"
        ? createElement("button", { onClick: sheet.handleOpen }, "Replace key")
        : createElement(KeyButton, {
            account: suite.accounts[0]?.account,
            label,
            onClick: sheet.handleOpen,
            suite,
          });
    return createElement(
      Fragment,
      null,
      opener,
      createElement(KeySheet, {
        onLink: async (key: KeyInput) => {
          sent.push(key);
          setProblem(answer ?? null);
          await Promise.resolve();
          sheet.answered();
        },
        onOpenChange: sheet.handleOpenChange,
        open: sheet.open,
        pending: false,
        problem,
        target:
          label === "replace" || label === "reconnect"
            ? { action: label, title: ACCOUNT.who }
            : undefined,
        suite,
      })
    );
  };
  act(() => {
    root.render(createElement(Harness));
  });
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  return { container, sent };
};

const buttonNamed = (scope: ParentNode, text: string) =>
  [...scope.querySelectorAll("button")].find(
    (each) => each.textContent?.trim() === text
  );

const dialog = () => document.querySelector("[role=dialog]");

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

/** Opens the sheet with the row's button, pastes a key and sends it, until connect has answered. */
const pasteThrough = async (scope: ParentNode, opener: string) => {
  const open = buttonNamed(scope, opener);
  assert.ok(open, `the row offers ${opener}`);
  act(() => {
    open.click();
  });
  const sheet = dialog();
  assert.ok(sheet, "the sheet opened");
  const field = sheet.querySelector("input[type=password]");
  assert.ok(field instanceof HTMLInputElement, "the sheet takes the key");
  act(() => {
    type(field, PASTED);
  });
  const submit = sheet.querySelector("button[type=submit]");
  assert.ok(submit instanceof HTMLButtonElement);
  // What the sheet said, before sending closes it.
  const said = { button: submit.textContent?.trim(), text: sheet.textContent };
  await act(async () => {
    submit.click();
    await Promise.resolve();
  });
  return said;
};

test("a key given once closes its sheet once connect took it, as every key sheet does", async () => {
  const { container, sent } = draw(exitNode, "first");
  await pasteThrough(container, "Give the key");
  assert.deepEqual(sent, [{ key: PASTED }]);
  assert.equal(dialog(), null, "the sheet closed");
});

test("a refused key leaves its sheet open, saying why", async () => {
  const { container } = draw(
    exitNode,
    "first",
    "That doesn't look like a key for Home exit node."
  );
  await pasteThrough(container, "Give the key");
  const sheet = dialog();
  assert.ok(sheet, "the sheet stays open");
  assert.match(sheet.textContent ?? "", /doesn't look like a key/u);
});

test("Replace key opens a sheet that replaces that account's key, and closes once the key was taken", async () => {
  const kept = cloudflare({ oneCopy: true });
  assert.equal(rowOffers(kept), "another");
  const { container, sent } = draw(kept, "replace");
  const said = await pasteThrough(container, "Replace key");
  assert.match(said.text ?? "", /Replace the Cloudflare DNS key/u);
  assert.equal(said.button, "Replace key", "its button says what it does");
  assert.deepEqual(sent, [{ key: PASTED }]);
  assert.equal(dialog(), null, "the sheet closed");
});

test("a copy per account keeps Add another account", () => {
  assert.equal(rowOffers(cloudflare({ readers: "owner" })), "another");
});

test("a declared key saved here before is offered as on any key row", () => {
  const saved: SuiteRow = {
    ...cloudflare({ oneCopy: true }, []),
    keyHere: { saved: true, service: "cloudflare-dns" },
  };
  assert.equal(rowOffers(saved), "first");
  assert.equal(
    nextStep(saved),
    "You saved your Cloudflare DNS key here before. Connect it, or paste a new one."
  );
});

/** The path of the mark a row draws, or none when it draws its initials. */
const markOf = (container: HTMLElement) =>
  container.querySelector("svg path")?.getAttribute("d") ?? undefined;

/** Draws a suite's logo. */
const drawLogo = (suite: SuiteRow) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(createElement(SuiteLogo, { suite }));
  });
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  return container;
};

/** The path of a mark the package has, by its id. */
const pathOf = (id: string) => {
  const logo = logoOf(id);
  assert.equal(logo.kind, "icon", `the package has ${id}'s mark`);
  return "path" in logo ? logo.path : undefined;
};

test("a row wears the logo its declaration names, and a declared id that starts with a known one wears that one's", () => {
  assert.equal(markOf(drawLogo(exitNode)), pathOf("tailscale"));
  assert.equal(markOf(drawLogo(cloudflare())), pathOf("cloudflare"));
  // A row with no logo of its own and no known id shows the plug, never its initials.
  const { logo: _logo, ...plain } = exitNode.declared ?? KEY;
  const unknown = drawLogo({ ...exitNode, declared: plain });
  assert.equal(markOf(unknown), ICONS["own-service"].path);
  assert.equal(unknown.querySelector("text"), null);
});

/** A key's adder as the page draws it, with a page that records what it was asked to link. */
const drawAdder = (suite: SuiteRow, label: KeyAdderLabel, account?: string) => {
  const linked: KeyInput[] = [];
  const give: Give = {
    // The consent connect gives once the person said replace, for that account's copy.
    consent: async () => await Promise.resolve("consent-for-one-copy-0001"),
    forgetInput: () => {
      // Not used here.
    },
    giveInput: async () => {
      await Promise.resolve();
    },
    linkKey: async (_suite, key) => {
      linked.push(key);
      await Promise.resolve();
    },
    pending: () => false,
    putAwayInputs: () => assert.fail("nothing is put away"),
    removeApp: () => assert.fail("no app on a key row"),
    saveApp: async () => {
      await Promise.resolve();
    },
    saveAppAndSignIn: async () => {
      await Promise.resolve();
    },
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const props: Parameters<typeof KeyAdderView>[0] = {
    account,
    ask: async () => await Promise.resolve(true),
    // An account's menu in the page: what opens the sheet of Replace key.
    button: (open) => createElement("button", { onClick: open }, "Replace key"),
    give,
    label,
    problem: null,
    suite,
  };
  act(() => {
    root.render(createElement(KeyAdderView, props));
  });
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  return { container, linked };
};

test("a key pasted from one account's row is sent with that account: Reconnect and Replace key; a first key is not", async () => {
  const kept = cloudflare({ oneCopy: true });
  const waiting = cloudflare({ readers: "owner" }, [
    { ...ACCOUNT, keptAt: ["cloudflare-dns"], keptElsewhere: true },
  ]);
  const replace = drawAdder(kept, "replace", ACCOUNT.account);
  await pasteThrough(replace.container, "Replace key");
  const reconnect = drawAdder(waiting, "reconnect", ACCOUNT.account);
  await pasteThrough(reconnect.container, "Reconnect");
  const first = drawAdder(cloudflare({}, []), "first");
  await pasteThrough(first.container, "Connect Cloudflare DNS");
  assert.deepEqual(replace.linked, [{ account: ACCOUNT.account, key: PASTED }]);
  // Its copy waits on a key kept elsewhere: the person's yes and its consent go along.
  assert.deepEqual(reconnect.linked, [
    {
      account: ACCOUNT.account,
      key: PASTED,
      replace: "consent-for-one-copy-0001",
    },
  ]);
  assert.deepEqual(first.linked, [{ key: PASTED }]);
});
