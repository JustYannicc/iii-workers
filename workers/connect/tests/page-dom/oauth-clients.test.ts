import assert from "node:assert/strict";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { test } from "vitest";

import { startReplacing } from "../../ui/src/declared.ts";
import {
  AccountClient,
  OAuthClientPicker,
  clientForAccount,
  usableClientChoice,
  withClientChoice,
} from "../../ui/src/oauth-client-picker.tsx";
import type {
  Action,
  AccountRow,
  OAuthApp,
  SuiteRow,
} from "../../ui/src/suites.ts";

const app = (
  ref: string,
  name: string,
  accounts: readonly string[]
): OAuthApp => ({
  accounts,
  clientId: `${name}-id`,
  isDefault: name === "Personal",
  name,
  redirects: { redirect: "https://engine.example.com/connect/callback" },
  ref,
  secretSet: true,
  usable: true,
});

const account: AccountRow = {
  account: "work",
  again: { input: { account: "work", service: "google" }, kind: "sign-in" },
  details: [],
  inputs: [],
  isDefault: true,
  labels: [],
  named: true,
  needsPerson: true,
  on: ["Gmail"],
  turnOn: [],
  who: "ada.work@example.com",
};

const suite = (clients: readonly OAuthApp[]): SuiteRow => ({
  accounts: [account],
  clients,
  connect: { input: { service: "gmail" }, kind: "sign-in" },
  declared: {
    keptElsewhere: true,
    kind: "key",
    owner: "running",
    readers: "owner",
  },
  id: "google",
  name: "Google",
  services: [{ id: "gmail", name: "Gmail" }],
  takes: "sign_in",
});

test("an account row says which saved OAuth app it uses", () => {
  const row = suite([
    app("personalref", "Personal", ["main"]),
    app("workref", "Work", ["work"]),
  ]);
  const client = clientForAccount(row, account.account);
  assert.equal(client?.name, "Work");
  const markup = renderToStaticMarkup(
    createElement(AccountClient, { row: account, suite: row })
  );
  assert.match(markup, /OAuth app:/u);
  assert.match(markup, />Work</u);
  assert.doesNotMatch(markup, /work-id|secret|password/iu);
});

test("the closed client picker shows the chosen app name, not its ref", () => {
  const row = suite([
    app("personalref", "Personal", ["main"]),
    app("workref", "Work", ["work"]),
  ]);
  const markup = renderToStaticMarkup(
    createElement(OAuthClientPicker, {
      onChange: () => assert.fail("rendering does not select a client"),
      suite: row,
      value: "workref",
    })
  );
  const trigger = /<button\b[^>]*>(?<label>.*?)<\/button>/su.exec(markup)
    ?.groups?.label;
  assert.ok(trigger !== undefined, "the picker has a button to open it");
  assert.match(trigger, /Work/u);
  assert.doesNotMatch(trigger, /workref/u);
});

test("a deliberate client choice survives the existing confirmation before sign-in", async () => {
  const selected = withClientChoice(
    { input: { account: "work", service: "gmail" }, kind: "sign-in" },
    "workref"
  );
  let started: Action | undefined;
  await startReplacing(
    suite([app("workref", "Work", ["work"])]),
    selected,
    true,
    async () => await Promise.resolve(true),
    async () => await Promise.resolve("replace-consent"),
    (action) => {
      started = action;
    }
  );
  assert.equal(started?.input.client_ref, "workref");
  assert.equal(started?.replace, "replace-consent");
});

test("automatic selection leaves a new sign-in to Connect's default", () => {
  const action = withClientChoice(
    { input: { service: "gmail" }, kind: "sign-in" },
    undefined
  );
  assert.equal("client_ref" in action.input, false);
});

test("automatic selection preserves a retry's explicit client ref", () => {
  const retry: Action = {
    input: { account: "work", client_ref: "workref", service: "gmail" },
    kind: "sign-in",
  };
  assert.equal(withClientChoice(retry, undefined), retry);
});

test("a removed or unusable client cannot remain selected", () => {
  const row = suite([app("personalref", "Personal", ["main"])]);
  assert.equal(usableClientChoice(row, "workref"), undefined);
  const unavailable = { ...app("workref", "Work", ["work"]), usable: false };
  assert.equal(usableClientChoice(suite([unavailable]), "workref"), undefined);
});

test("an account whose client disappeared can explicitly pick the only remaining client", () => {
  const remaining = app("personalref", "Personal", ["main"]);
  const row = suite([remaining]);
  const markup = renderToStaticMarkup(
    createElement(OAuthClientPicker, {
      onChange: () => assert.fail("rendering does not select a client"),
      suite: row,
      value: remaining.ref,
    })
  );
  assert.match(markup, /Personal/u);
  assert.ok(account.again);
  assert.equal(
    withClientChoice(account.again, remaining.ref).input.client_ref,
    remaining.ref
  );
});

test("the picker and account show the site, and a choice cannot follow a change of site", () => {
  const east = {
    ...app("first", "Personal", ["work"]),
    isDefault: true,
    site: "east.example.com",
  };
  const other = {
    ...app("third", "Spare", []),
    isDefault: false,
    site: "east.example.com",
  };
  const west = {
    ...app("second", "Other", []),
    site: "west.example.com",
    clientId: east.clientId,
    isDefault: true,
  };
  const row = {
    ...suite([east, other, west]),
    asksSite: { name: "Your site" },
  };
  const picker = (site: string) =>
    renderToStaticMarkup(
      createElement(OAuthClientPicker, {
        onChange: () => assert.fail("rendering does not select a client"),
        suite: row,
        site,
        value: east.ref,
      })
    );
  assert.equal(picker(""), "");
  assert.equal(picker("unknown.example.com"), "");
  assert.match(picker(east.site), /Personal · default/u);
  assert.match(picker(east.site), /east\.example\.com/u);
  // One app there, the one a sign-in uses anyway: nothing to pick.
  assert.equal(picker(west.site), "");
  assert.equal(usableClientChoice(row, east.ref, west.site), undefined);
  assert.equal(
    usableClientChoice(row, east.ref, " EAST.example.com "),
    east.ref
  );
  const bound = renderToStaticMarkup(
    createElement(AccountClient, { row: account, suite: row })
  );
  assert.match(bound, /east\.example\.com/u);
});

test("an account's row names its app and offers another only where there is one", () => {
  const drawn = (...clients: Parameters<typeof suite>[0]) =>
    renderToStaticMarkup(
      createElement(
        "div",
        null,
        createElement(AccountClient, { row: account, suite: suite(clients) }),
        createElement(OAuthClientPicker, {
          account: account.account,
          onChange: () => assert.fail("rendering does not select a client"),
          site: "east.example.com",
          suite: suite(clients),
          value: undefined,
        })
      )
    );
  const own = app("first", "Personal", [account.account]);
  assert.equal(drawn(own), "<div></div>");
  assert.match(drawn(own, app("second", "Other", [])), /OAuth app.*Automatic/u);
  // Its old app is gone: the one left has to be picked.
  assert.match(drawn(app("second", "Other", [])), /Automatic/u);
});

test("after a move Automatic sends no old ref and the account still names its previous client", () => {
  const old = { ...app("old", "Original", ["work"]), usable: false };
  const row = suite([app("new", "Personal", []), old]);
  const note = renderToStaticMarkup(
    createElement(AccountClient, { row: account, suite: row })
  );
  assert.match(note, /Original/u);
  assert.match(note, /previous sign-in address/iu);
  assert.doesNotMatch(note, /Choose a client/iu);
  const selected = usableClientChoice(row, old.ref);
  assert.equal(selected, undefined);
  assert.ok(account.again);
  assert.equal(
    withClientChoice(account.again, selected).input.client_ref,
    undefined
  );
  const picker = renderToStaticMarkup(
    createElement(OAuthClientPicker, {
      onChange: () => assert.fail("rendering does not select a client"),
      suite: row,
      value: selected,
    })
  );
  assert.match(picker, /Automatic/u);
  assert.match(picker, /new sign-in address/u);
  assert.doesNotMatch(picker, /Original/u);
});
