// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { act, createElement } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test } from "vitest";

import { sample } from "../../ui/fixtures/sample.ts";
import { RedirectRow } from "../../ui/src/redirect-uris.tsx";
import { AppSheet, KIT_CONTROLS } from "../../ui/src/sheets.tsx";
import { signInsOf } from "../../ui/src/suites.ts";
import type { ClientEntry, SuiteRow } from "../../ui/src/suites.ts";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const NOW = "https://now.example.com:8443/connect/callback";
const NEXT = "https://next.example.com/connect/callback";
const OLD = "https://old.example.com/connect/callback";
const GOOGLE =
  "In Google Cloud console: APIs & Services → Credentials → your OAuth client (Web application) → Authorized redirect URIs → Add URI.";

const google = (change: Partial<ClientEntry>): SuiteRow => {
  const rows = signInsOf(
    sample.services,
    [],
    [
      {
        name: "Google",
        accounts_bound: [],
        default: false,
        secret_set: false,
        redirect_uri: NOW,
        services: ["gmail", "google-drive"],
        state: "needed",
        suite: "google",
        ...change,
      },
    ]
  );
  const found = rows.find((row) => row.id === "google");
  assert.ok(found);
  return found;
};

const mount = (node: ReactNode) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(node);
  });
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  return container;
};

const rowOf = (suite: SuiteRow) =>
  mount(createElement(RedirectRow, { Copy: KIT_CONTROLS.Copy, suite }));

const copy = async (root: ParentNode, label: string, uri: string) => {
  const address = [...root.querySelectorAll("dt")].find(
    (term) => term.textContent === label
  )?.nextElementSibling;
  assert.equal(address?.querySelector("code")?.textContent, uri);
  const button = address?.querySelector("button");
  assert.ok(button instanceof HTMLButtonElement);
  assert.equal(button.type, "button");
  assert.equal(
    button.getAttribute("aria-label"),
    label === "Now"
      ? "Copy the redirect address"
      : "Copy the planned redirect address"
  );
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
  assert.equal(await navigator.clipboard.readText(), uri);
};

test("the setup sheet gives the Google instructions and copies the exact callback", async () => {
  mount(
    createElement(AppSheet, {
      onOpenChange: () => assert.fail("the sheet stays open"),
      onSave: () => assert.fail("copying must not submit the app"),
      open: true,
      pending: false,
      problem: null,
      suite: google({}),
    })
  );
  const sheet = document.querySelector('[role="dialog"]');
  assert.ok(sheet);
  assert.ok(sheet.textContent.includes(GOOGLE));
  assert.match(sheet.textContent, /Redirect URI to add/u);
  await copy(sheet, "Now", NOW);
});

test.each(["needed", "set"] as const)(
  "the %s row shows instructions before any failure, even without a setup record",
  async (state) => {
    const row = rowOf(google({ state, client_id: "app" }));
    assert.ok(row.textContent.includes(GOOGLE));
    assert.doesNotMatch(
      row.textContent,
      /After the move|Sign-in address at setup|has since changed/u
    );
    await copy(row, "Now", NOW);
  }
);

test("a matching record is visible without a move warning", () => {
  const row = rowOf(
    google({ client_id: "app", registered_redirect_uri: NOW, state: "set" })
  );
  assert.match(row.textContent, /Sign-in address at setup/u);
  assert.doesNotMatch(row.textContent, /has since changed|After the move/u);
});

test("a move distinguishes the active, planned and recorded callbacks without claiming what Google allows", async () => {
  const row = rowOf(
    google({
      client_id: "app",
      next_redirect_uri: NEXT,
      redirect_changed: true,
      registered_redirect_uri: OLD,
      state: "set",
    })
  );
  assert.deepEqual(
    [...row.querySelectorAll("dt")].map((term) => term.textContent),
    ["After the move", "Now", "Sign-in address at setup"]
  );
  assert.match(row.textContent, /no edit is needed/u);
  assert.match(row.textContent, /sign-in address has since changed/u);
  assert.match(row.textContent, /Sign-ins still use a different address/u);
  assert.doesNotMatch(
    row.textContent,
    /add both|add the address shown under Now/iu
  );
  assert.equal(row.querySelector("code")?.textContent, NEXT);
  assert.equal([...row.querySelectorAll("code")].at(-1)?.textContent, OLD);
  await copy(row, "After the move", NEXT);
  assert.equal(row.querySelector("details")?.open, false);
  assert.equal(row.querySelector("details button"), null);
  assert.equal(row.querySelector("details")?.textContent.includes(NOW), true);
});

test("a service supplies its own directions, with a fallback for a missing description", () => {
  const how = "Open your app settings and choose Allowed URLs.";
  const services = sample.services.filter(
    (service) => service.id === "zendesk"
  );
  const draw = (instructions?: string) => {
    const [suite] = signInsOf(
      instructions === undefined
        ? services
        : services.map((service) => ({
            ...service,
            connecting: { app_from: { how: instructions } },
          })),
      [],
      sample.clients
    );
    assert.ok(suite);
    return rowOf(suite).textContent;
  };
  assert.ok(draw(how).includes(how));
  assert.ok(
    draw().includes("Add it to your app's allowed redirect or callback URLs.")
  );
});

test("a client that registers itself needs no setup instructions", () => {
  const suite = signInsOf(sample.services, [], sample.clients).find(
    (row) => row.id === "todoist"
  );
  assert.ok(suite);
  assert.equal(rowOf(suite).textContent, "");
});

test("changing a callback keeps the app link without asking for a new secret", () => {
  const url = "https://dev.example.com/apps";
  const how = "Register Your Application. Then Manage, New Secret.";
  const services = sample.services
    .filter((service) => service.id === "zendesk")
    .map((service) => ({ ...service, connecting: { app_from: { how, url } } }));
  const [suite] = signInsOf(
    services,
    [],
    sample.clients.map((client) => ({
      ...client,
      client_id: "existing",
      state: "set" as const,
      redirect_changed: true as const,
      registered_redirect_uri: OLD,
    }))
  );
  assert.ok(suite);
  const row = rowOf(suite);
  assert.equal(row.querySelector("a")?.href, url);
  assert.match(row.textContent, /allowed redirect or callback URLs/u);
  assert.doesNotMatch(row.textContent, /Register Your Application|New Secret/u);
});

test("a configured Google app keeps the service's redirect instructions once", () => {
  const how =
    "Open your OAuth client and add the address under Authorized redirect URIs, then Save.";
  const [suite] = signInsOf(
    sample.services
      .filter((service) => service.suite === "google")
      .map((service) => ({
        ...service,
        connecting: { app_from: { how } },
      })),
    [],
    sample.clients
  );
  assert.ok(suite?.givenApp);
  const row = rowOf(suite);
  assert.ok(row.textContent.includes(how));
  assert.equal(row.textContent.split("Authorized redirect URIs").length, 2);
});
