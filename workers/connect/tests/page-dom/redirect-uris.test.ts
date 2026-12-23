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

const ADDRESS = "Redirect address to add";

const copy = async (root: ParentNode, uri: string) => {
  const address = [...root.querySelectorAll("dt")].find(
    (term) => term.textContent === ADDRESS
  )?.nextElementSibling;
  assert.equal(address?.querySelector("code")?.textContent, uri);
  const button = address?.querySelector("button");
  assert.ok(button instanceof HTMLButtonElement);
  assert.equal(button.type, "button");
  assert.equal(button.getAttribute("aria-label"), "Copy the redirect address");
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
  assert.equal(await navigator.clipboard.readText(), uri);
  assert.equal(
    address?.querySelector('[role="status"]')?.textContent,
    "Copied"
  );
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
  await copy(sheet, NOW);
});

test.each(["needed", "set"] as const)(
  "the %s row shows instructions before any failure, even without a setup record",
  async (state) => {
    const row = rowOf(google({ state, client_id: "app" }));
    assert.ok(row.textContent.includes(GOOGLE));
    await copy(row, NOW);
  }
);

test("a planned move and an address from before stay off the page: only the one sent shows", async () => {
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
    [...row.querySelectorAll("code")].map((code) => code.textContent),
    [NOW]
  );
  assert.equal(row.textContent.includes(NEXT), false);
  assert.equal(row.textContent.includes(OLD), false);
  await copy(row, NOW);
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

test("a link to the app the person has reads otherwise than one to the form for a new app", () => {
  const url = "https://dev.example.com/apps";
  const form = "https://dev.example.com/apps?new=1";
  const services = sample.services
    .filter((service) => service.id === "zendesk")
    .map((service) => ({
      ...service,
      connecting: { app_from: { how: "Create it.", new_url: form, url } },
    }));
  const linkOf = (change: Partial<ClientEntry>) => {
    const [suite] = signInsOf(
      services,
      [],
      sample.clients.map((client) => ({ ...client, ...change }))
    );
    assert.ok(suite);
    const link = rowOf(suite).querySelector("a");
    return [link?.href, link?.textContent.trim()];
  };
  assert.deepEqual(linkOf({ state: "needed" }), [
    form,
    "Where to get the app (dev.example.com) (opens in a new tab)",
  ]);
  assert.deepEqual(linkOf({ client_id: "existing", state: "set" }), [
    url,
    "Find your app (dev.example.com) (opens in a new tab)",
  ]);
});

test("a guide is never said to be where the person finds their app", () => {
  const services = sample.services
    .filter((service) => service.id === "zendesk")
    .map((service) => ({
      ...service,
      connecting: { app_from: { url: "https://help.example.com/oauth" } },
    }));
  const [suite] = signInsOf(
    services,
    [],
    sample.clients.map((client) => ({
      ...client,
      client_id: "existing",
      state: "set" as const,
    }))
  );
  assert.ok(suite);
  assert.equal(
    rowOf(suite).querySelector("a")?.textContent.trim(),
    "Where to get the app (help.example.com) (opens in a new tab)"
  );
});
