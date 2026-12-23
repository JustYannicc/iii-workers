// @vitest-environment happy-dom
// The Connections row and key sheet, with the page's atoms and an in-memory console.
// The connected status comes from the lists the page reads again after a paste.
import assert from "node:assert/strict";

import { ConnectionRow } from "console-blocks/blocks/settings";
import { Schema } from "effect";
import { ConsolePage, useAtomSet, useAtomValue } from "iii-effect-ui/react";
import { fakeConsole } from "iii-effect-ui/testing";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test } from "vitest";

import { linkNewKey } from "../../src/contracts.ts";
import { keyForPage } from "../../ui/src/actions.ts";
import type { Give } from "../../ui/src/actions.ts";
import { KeyAdderView } from "../../ui/src/key-sheet.tsx";
import { suiteLook } from "../../ui/src/look.ts";
import { nextStep } from "../../ui/src/next-step.ts";
import { linkKeyHere, problems, shown } from "../../ui/src/state.ts";
import { suitesOf } from "../../ui/src/suites.ts";
import type { Account, ServiceEntry } from "../../ui/src/suites.ts";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const fleet: ServiceEntry = {
  accounts: [],
  connecting: { key_from: { url: "https://fleet.example.com/clients" } },
  id: "fleet",
  key_labels: { user: "Client ID", key: "Client secret" },
  name: "Fleet",
  sign_in_url: "https://engine.example.com/connect/start?service=fleet",
  suite: "fleet",
  suite_name: "Fleet",
  takes: "key",
};

const account: Account = {
  account: "main",
  connected_at: "2026-12-20T09:00:00Z",
  default: true,
  identity: { id: "ada", name: "Ada" },
  labels: [],
  named: true,
  scopes: [],
  service: fleet.id,
  services: [fleet.id],
  sign_in_url: fleet.sign_in_url,
  proof: "proved",
  status: "connected",
};

const unused = (): never => {
  throw new Error("A client needs only its ID and secret");
};

const ClientRow = () => {
  const { data } = useAtomValue(shown);
  const failures = useAtomValue(problems);
  const link = useAtomSet(linkKeyHere, { mode: "promise" });
  if (data === null) {
    return null;
  }
  const [suite] = suitesOf(data.services, data.accounts, data.clients);
  assert.ok(suite);
  const [row] = suite.accounts;
  const give: Give = {
    consent: unused,
    forgetInput: unused,
    giveInput: unused,
    linkKey: async (service, input) => {
      await link(keyForPage(service, input));
    },
    pending: () => false,
    putAwayInputs: () => assert.fail("nothing is put away"),
    removeApp: unused,
    saveApp: unused,
    saveAppAndSignIn: unused,
  };
  return createElement(ConnectionRow, {
    actions: createElement(KeyAdderView, {
      account: row?.account,
      ask: unused,
      button: (open) =>
        createElement("button", { onClick: open }, "Replace secret"),
      give,
      label: row === undefined ? "first" : "replace",
      problem: failures[suite.id] ?? null,
      suite,
    }),
    children: nextStep(suite),
    name: suite.name,
    status: suiteLook(suite).status,
  });
};

const draw = async (first: string, second: string) => {
  let accepted = 0;
  const host = fakeConsole((id, payload) => {
    switch (id) {
      case "connect::services::list": {
        return { services: [fleet] };
      }
      case "connect::accounts::list": {
        return { accounts: accepted === 0 ? [] : [account] };
      }
      case "connect::clients::list": {
        return { clients: [] };
      }
      case linkNewKey.id: {
        const given = Schema.decodeUnknownSync(linkNewKey.input)(payload);
        assert.equal(given.service, fleet.id);
        assert.equal(given.user, accepted === 0 ? "client-7" : undefined);
        assert.equal(
          given.account,
          accepted === 0 ? undefined : account.account
        );
        assert.ok(given.key === (accepted === 0 ? first : second));
        accepted += 1;
        return account;
      }
      default: {
        return unused();
      }
    }
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  await act(async () => {
    root.render(
      createElement(ConsolePage, { host, children: createElement(ClientRow) })
    );
    await Promise.resolve();
  });
  return {
    accepted: () => accepted,
    calls: () =>
      host.calls.filter(({ functionId }) => functionId === linkNewKey.id)
        .length,
    container,
  };
};

const openSheet = (container: HTMLElement) => {
  const button = container.querySelector("button");
  assert.ok(button);
  act(() => {
    button.click();
  });
  const form = document.querySelector("[role=dialog] form");
  assert.ok(form);
  const fields = form.querySelectorAll("input");
  const [user, secret] = fields;
  assert.ok(user && secret);
  assert.equal(fields.length, 2);
  assert.deepEqual(
    [...form.querySelectorAll("label")].map((label) => [
      label.htmlFor,
      label.textContent,
    ]),
    [
      [user.id, "Client ID"],
      [secret.id, "Client secret"],
    ]
  );
  assert.equal(user.type, "text");
  assert.equal(secret.type, "password");
  assert.ok(user.value === "" && secret.value === "");
  const submit = form.querySelector("button[type=submit]");
  assert.ok(submit instanceof HTMLButtonElement);
  return { user, secret, submit };
};

const type = (field: HTMLInputElement, text: string) => {
  const native:
    | { readonly set?: (this: HTMLInputElement, value: string) => void }
    | undefined = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value"
  );
  const set = native?.set;
  assert.ok(set);
  act(() => {
    set.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

test("Connections asks for just the client ID and secret, connects and accepts a replacement secret alone", async () => {
  const first = crypto.randomUUID();
  const second = crypto.randomUUID();
  const page = await draw(first, second);
  const form = openSheet(page.container);
  assert.equal(form.user.getAttribute("aria-describedby"), null);
  assert.doesNotMatch(document.body.textContent, /\bkey\b/iu);
  type(form.secret, first);
  act(() => {
    form.submit.click();
  });
  assert.equal(page.calls(), 0);
  assert.match(document.body.textContent, /Give the Client ID/u);
  assert.ok(form.secret.value === "");
  type(form.user, "  client-7  ");
  type(form.secret, first);
  await act(async () => {
    form.submit.click();
    assert.ok(form.secret.value === "");
    await Promise.resolve();
  });
  assert.equal(page.accepted(), 1);
  assert.equal(document.querySelector("[role=dialog]"), null);
  assert.match(page.container.textContent, /Connected/u);
  assert.ok(!document.body.textContent.includes(first));
  const rotate = openSheet(page.container);
  const hint = rotate.user.getAttribute("aria-describedby");
  assert.ok(hint !== null && hint !== "");
  assert.equal(
    document.querySelector(`[id="${hint}"]`)?.textContent,
    "Leave blank to keep the current Client ID."
  );
  type(rotate.secret, second);
  await act(async () => {
    rotate.submit.click();
    await Promise.resolve();
  });
  assert.equal(page.accepted(), 2);
  assert.equal(page.calls(), 2);
  assert.ok(rotate.secret.value === "");
  assert.doesNotMatch(document.body.textContent, /\bkey\b/iu);
});
