// @vitest-environment happy-dom
// Replace key and Reconnect on a key service's account rows, drawn with the kit in a DOM as the page draws it:
// each account's button and sheet name that account by its title, so two accounts' sheets never
// read alike and the person sees whose key they overwrite before they paste.
import assert from "node:assert/strict";

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { test } from "vitest";

import { AccountLabels } from "../../ui/src/account-services.tsx";
import type { Give } from "../../ui/src/actions.ts";
import { declaredAccountLine } from "../../ui/src/declared.ts";
import { KeyAdderView } from "../../ui/src/key-sheet.tsx";
import { accountTitle } from "../../ui/src/look.ts";
import { rowOffers } from "../../ui/src/next-step.ts";
import { suitesOf } from "../../ui/src/suites.ts";
import type { Account, AccountRow, ServiceEntry } from "../../ui/src/suites.ts";

declare global {
  // React's switch for act() outside a test library.
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const BASE = "https://engine.example.com:3111";

const EXA: ServiceEntry = {
  accounts: [],
  id: "exa",
  name: "Exa",
  sign_in_url: `${BASE}/connect/start?service=exa`,
  suite: "exa",
  suite_name: "Exa",
  takes: "key",
};

/** An Exa account as connect::accounts::list answers it, under the name the person gave it. */
const exaAccount = (account: string): Account => ({
  account,
  connected_at: "2026-12-20T09:00:00Z",
  default: account === "home",
  identity: { id: "key:0123456789abcdef", name: account },
  identity_unknown: true,
  labels: [],
  named: true,
  scopes: [],
  service: "exa",
  services: ["exa"],
  sign_in_url: `${BASE}/connect/start?service=exa&account=${account}`,
  status: "connected",
});

const give: Give = {
  // No consent is asked: an account's own key replaced here names no copy.
  consent: async () => await Promise.resolve<string | undefined>("unused"),
  forgetInput: () => {
    // Not used here.
  },
  giveInput: async () => {
    await Promise.resolve();
  },
  linkKey: async () => {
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

const dialog = () => document.querySelector("[role=dialog]");

/** One account's key sheet as its row draws it: opened, its button's name and sheet's title read. */
const openSheet = (
  suite: ReturnType<typeof suitesOf>[number],
  row: AccountRow,
  label: "replace" | "reconnect" = "replace"
) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      createElement(KeyAdderView, {
        account: row.account,
        ask: async () => await Promise.resolve(true),
        // An account's menu in the page (account-menu.test.ts): what opens Replace key's sheet.
        button: (handleOpen: () => void) =>
          createElement("button", { onClick: handleOpen }, "Replace key"),
        give,
        label,
        problem: null,
        suite,
        title: accountTitle(row).title,
      })
    );
  });
  const open = container.querySelector("button");
  assert.ok(open, "the row offers its key form");
  assert.equal(
    open.textContent?.trim(),
    label === "replace" ? "Replace key" : "Reconnect"
  );
  act(() => {
    open.click();
  });
  const sheet = dialog();
  assert.ok(sheet, "the sheet opened");
  const said = {
    label: open.getAttribute("aria-label"),
    sheet: sheet.textContent ?? "",
  };
  // Gone before the next account's is drawn, so the sheet read next is that one's.
  act(() => {
    root.unmount();
  });
  container.remove();
  assert.equal(dialog(), null, "the sheet is gone");
  return said;
};

test("Replace key on each of two accounts names the account whose key it replaces", () => {
  const [suite] = suitesOf([EXA], [exaAccount("home"), exaAccount("work")]);
  assert.ok(suite, "Exa is a row");
  const [home, work] = suite.accounts;
  assert.ok(home && work, "both accounts are rows");
  const homeSaid = openSheet(suite, home);
  assert.match(homeSaid.sheet, /Replace the Exa key for home/u);
  const workSaid = openSheet(suite, work);
  assert.match(workSaid.sheet, /Replace the Exa key for work/u);
  assert.doesNotMatch(workSaid.sheet, /for home/u);
});

test("Reconnect names the account whose key will change in each sheet", () => {
  const [suite] = suitesOf(
    [EXA],
    ["home", "work"].map((account) => ({
      ...exaAccount(account),
      status: "needs_sign_in" as const,
    }))
  );
  assert.ok(suite);
  assert.equal(suite.accounts.length, 2);
  for (const row of suite.accounts) {
    const said = openSheet(suite, row, "reconnect");
    assert.equal(said.label, `Reconnect ${row.account} at Exa`);
    assert.ok(
      said.sheet.includes(`Reconnect ${row.account} at Exa`),
      said.sheet
    );
  }
});

test("a fixed-name copy offers another account and marks only the account delivering as Active", () => {
  const declared = {
    kind: "key",
    one_copy: true,
    owner: "running",
    readers: "none",
  } as const;
  const container = document.createElement("div");
  const root = createRoot(container);
  const draw = (home: Account) => {
    const [suite] = suitesOf(
      [{ ...EXA, declared }],
      [home, exaAccount("work")]
    );
    assert.ok(suite);
    const label = rowOffers(suite);
    assert.equal(label, "another");
    act(() => {
      root.render(
        createElement(
          "div",
          null,
          createElement(KeyAdderView, {
            suite,
            give,
            problem: null,
            label,
            ask: async () => await Promise.resolve(true),
          }),
          createElement(
            "ul",
            null,
            suite.accounts.map((row) =>
              createElement(
                "li",
                { key: row.account },
                row.account,
                createElement(AccountLabels, { row, suite }),
                declaredAccountLine(suite, row)
              )
            )
          )
        )
      );
    });
  };
  draw({ ...exaAccount("home"), delivers: true });
  assert.ok(
    container.querySelector('button[aria-label="Add another Exa account"]')
  );
  const rows = [...container.querySelectorAll("ul > li")];
  assert.equal(rows.length, 2);
  assert.match(rows[0]?.textContent ?? "", /home.*Active/u);
  assert.doesNotMatch(rows[1]?.textContent ?? "", /Active/u);
  draw({ ...exaAccount("home"), delivery_pending: true });
  assert.doesNotMatch(container.textContent ?? "", /Active/u);
  assert.match(container.textContent ?? "", /couldn't confirm.*next check/u);
  act(() => {
    root.unmount();
  });
});
