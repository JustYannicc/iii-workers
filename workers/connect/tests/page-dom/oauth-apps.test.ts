// @vitest-environment happy-dom
import assert from "node:assert/strict";

import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { fakeConsole } from "iii-effect-ui/testing";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test } from "vitest";

import { sample } from "../../ui/fixtures/sample.ts";
import { nextStep, rowOffers } from "../../ui/src/next-step.ts";
import { OAuthApps } from "../../ui/src/oauth-apps.tsx";
import { snapshot } from "../../ui/src/state.ts";
import { clientsAt, signInsOf } from "../../ui/src/suites.ts";
import type { SuiteRow } from "../../ui/src/suites.ts";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const now = "https://now.example.com:8443/connect/callback";
const planned = "https://after.example.com/connect/callback";
const recorded = "https://before.example.com/connect/callback";
const instructions = {
  url: "https://admin.example.com/clients",
  how: "Open the existing Web application and add the address under Authorized redirect URIs.",
};

// Read both clients through the page's actual contract decoder before drawing them.
const google = async (next = planned) => {
  const saved = sample.clients.find((client) => client.suite === "google");
  assert.ok(saved);
  const base = { ...saved, redirect_uri: now, next_redirect_uri: next };
  const clients = [
    {
      ...base,
      name: "Personal",
      client_ref: "second",
      client_id: "second-id",
      accounts_bound: [],
    },
    {
      ...base,
      name: "Work",
      default: false,
      secret_set: false,
      registered_redirect_uri: recorded,
      redirect_changed: true,
    },
  ];
  const services = sample.services
    .filter((each) => each.suite === "google")
    .map((each) => ({
      ...each,
      connecting: { app_from: instructions },
    }));
  const console = fakeConsole((id) => {
    switch (id) {
      case "connect::services::list": {
        return { services };
      }
      case "connect::clients::list": {
        return { clients };
      }
      case "connect::accounts::list": {
        return {
          accounts: sample.accounts.filter((each) => each.service === "google"),
        };
      }
      default: {
        return assert.fail(id);
      }
    }
  });
  const data = await Effect.runPromise(
    AtomRegistry.getResult(console.registry(), snapshot)
  );
  const [suite] = signInsOf(data.services, data.accounts, data.clients);
  assert.ok(suite);
  return suite;
};

const unexpected = () => assert.fail("no other write");

const mount = (suite: SuiteRow) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const removed: string[] = [];
  act(() => {
    root.render(
      createElement(OAuthApps, {
        suite,
        problem: null,
        give: {
          field: undefined,
          pending: () => false,
          saveApp: unexpected,
          consent: unexpected,
          forgetInput: unexpected,
          giveInput: unexpected,
          linkKey: unexpected,
          removeApp: async (row, ref) => {
            assert.equal(row.id, "google");
            removed.push(ref);
            await Promise.resolve();
          },
        },
      })
    );
  });
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  const button = (label: string) => {
    const found = [...container.querySelectorAll("button")].find(
      (element) =>
        (element.getAttribute("aria-label") ?? element.textContent) === label
    );
    assert.ok(found, label);
    return found;
  };
  return { button, container, removed };
};

test("two clients keep their own accounts and callback history, with setup instructions before any failure", async () => {
  const { button, container } = mount(await google());
  assert.ok(container.textContent.includes(instructions.how));
  assert.equal(container.querySelector("a")?.href, instructions.url);
  assert.match(
    container.textContent,
    /No secret stored \(older client\): add one with Edit/u
  );
  const work = button("Edit Work").closest("li");
  const personal = button("Edit Personal").closest("li");
  assert.ok(work && personal);
  assert.match(work.textContent, /Used by main, work/u);
  assert.match(work.textContent, /Sign-in address at setup/u);
  assert.ok(work.textContent.includes(recorded));
  assert.ok(!personal.textContent.includes(recorded));
  assert.equal(work.querySelector('[aria-label="Remove Work"]'), null);
  assert.match(personal.textContent, /Default/u);
  const checkCopy = async (label: string, uri: string) => {
    await act(async () => {
      button(label).click();
      await Promise.resolve();
    });
    assert.equal(await navigator.clipboard.readText(), uri);
  };
  assert.equal(container.querySelector("details button"), null);
  await checkCopy("Copy the planned redirect address", planned);
  assert.equal(
    container.querySelector('[aria-label="Copy the redirect address"]'),
    null
  );
  act(() => {
    button("Add another client").click();
  });
  const form = document.querySelector("form");
  assert.ok(form);
  assert.ok(!form.textContent.includes(recorded));
  const field = form.querySelector("input[type=password]");
  assert.ok(field instanceof HTMLInputElement);
  assert.equal(field.value, "");
});

test("a client with no accounts can be removed by reference after confirmation", async () => {
  const { button, removed } = mount(await google());
  act(() => {
    button("Remove Personal").click();
  });
  assert.deepEqual(removed, []);
  act(() => {
    button("Cancel").click();
  });
  assert.deepEqual(removed, []);
  act(() => {
    button("Remove Personal").click();
  });
  await act(async () => {
    button("Remove client").click();
    await Promise.resolve();
  });
  assert.deepEqual(removed, ["second"]);
});

test("once the planned redirect is active it appears only under Now", async () => {
  const { container } = mount(await google(now));
  assert.ok(container.textContent.includes(now));
  assert.doesNotMatch(container.textContent, /After the move|add both/iu);
});

const dynamic = (withInstructions: boolean) => {
  const services = sample.services
    .filter((entry) => entry.suite === "todoist")
    .map((entry) =>
      withInstructions
        ? { ...entry, connecting: { app_from: instructions } }
        : entry
    );
  const [suite] = signInsOf(services, [], sample.clients);
  assert.ok(suite);
  return suite;
};

test("an automatically registered app with instructions offers an optional first client without blocking sign-in", () => {
  const suite = dynamic(true);
  assert.equal(suite.needsApp, undefined);
  assert.equal(suite.importHere, undefined);
  assert.equal(rowOffers(suite), "first");
  assert.doesNotMatch(nextStep(suite) ?? "", /set up/iu);
  const { button, container } = mount(suite);
  assert.ok(container.textContent.includes(instructions.how));
  assert.equal(container.querySelector("a")?.href, instructions.url);
  assert.equal(button("Copy the redirect address").disabled, false);
  act(() => {
    button("Add client").click();
  });
  const form = document.querySelector("form");
  assert.ok(form);
  assert.ok(form.querySelector("input[type=password]"));
  assert.equal(form.querySelector("input[type=checkbox]"), null);
});

test("Todoist registers itself without offering app setup", () => {
  const suite = dynamic(false);
  assert.equal(suite.needsApp, undefined);
  assert.equal(rowOffers(suite), "first");
  assert.equal(mount(suite).container.childElementCount, 0);
});

test.each(["needed", "registers_itself"] as const)(
  "a %s setup row keeps the previous client editable without offering its old address for sign-in",
  (state) => {
    const service = sample.services.find((entry) => entry.id === "zendesk");
    const entry = sample.clients.find((client) => client.suite === "zendesk");
    assert.ok(entry && service);
    const setup = {
      ...entry,
      state,
      redirect_uri: now,
      next_redirect_uri: planned,
    };
    const [suite] = signInsOf(
      [{ ...service, connecting: { app_from: instructions } }],
      [],
      [
        setup,
        { ...setup, client_id: "old-app", client_ref: "old", name: "Previous" },
      ]
    );
    assert.ok(suite);
    assert.equal(suite.needsApp !== undefined, state === "needed");
    assert.equal(suite.importHere, undefined);
    assert.deepEqual(clientsAt(suite), []);
    assert.deepEqual(clientsAt(suite, "east"), []);
    const { button, container } = mount(suite);
    assert.ok(container.textContent.includes(now));
    assert.ok(container.textContent.includes(planned));
    assert.match(container.textContent, /previous sign-in address/u);
    assert.doesNotMatch(
      container.textContent,
      /default|Sign-in address at setup|has since changed/iu
    );
    act(() => {
      button("Edit Previous").click();
    });
    const form = document.querySelector("form");
    assert.ok(form);
    assert.match(form.textContent, /previous sign-in address/u);
    assert.doesNotMatch(form.textContent, /Redirect URI to add|Make default/u);
  }
);
