// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { act } from "react";
import { test, vi } from "vitest";

import { service as confluence } from "../../../confluence/src/service.ts";
import { service as gmail } from "../../../gmail/src/service.ts";
import { service as drive } from "../../../google-drive/src/service.ts";
import { service as jira } from "../../../jira/src/service.ts";
import { service as miro } from "../../../miro/src/service.ts";
import { service as patreon } from "../../../patreon/src/service.ts";
import { planetscale } from "../../../planetscale/src/service.ts";
import { service as spotify } from "../../../spotify/src/service.ts";
import { todoist } from "../../../todoist/src/service.ts";
import { service as trello } from "../../../trello/src/service.ts";
import { service as twitch } from "../../../twitch/src/service.ts";
import { service as zendesk } from "../../../zendesk/src/service.ts";
import { service as zoho } from "../../../zoho-people/src/service.ts";
import {
  saveAccount,
  services,
  suiteName,
  suiteOf,
} from "../../src/accounts.ts";
import type { Service } from "../../src/contracts.ts";
import { addClientLive } from "../../src/oauth-client-functions.ts";
import { listClientsLive } from "../../src/oauth-client-list.ts";
import { current, draw, target } from "./oauth-page.ts";

/** A service each company runs itself, at an address of its own. */
const forge: Service = {
  api: { base_url: "https://{site}" },
  auth: {
    authorization_endpoint: "https://{site}/oauth/authorize",
    client: { type: "operator" },
    issuer: "https://{site}",
    scopes: ["api"],
    token_endpoint: "https://{site}/oauth/token",
    type: "oauth2",
  },
  connecting: {
    app_from: {
      how: "Its settings, then Applications.",
      url: "https://example.org/help/apps",
    },
  },
  id: "forge",
  identity: { id: "id", name: "username", path: "/api/user" },
  name: "Forge",
  site: { example: "code.example.org", kind: "host", name: "Forge address" },
};

const providers = [
  { service: forge, site: "code.example.org" },
  { service: jira.service, more: [confluence.service] },
  { service: gmail.service, more: [drive.service] },
  { service: miro.service },
  { service: patreon.service },
  { service: spotify.service },
  { service: trello.service },
  { service: twitch.service },
  { service: zendesk.service, site: "east" },
  { service: zoho.service, site: "zoho.eu" },
];

const button = (root: ParentNode, label: string) => {
  const found = [...root.querySelectorAll("button")].find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent) === label
  );
  assert.ok(found, label);
  return found;
};
const click = async (root: ParentNode, label: string) => {
  await act(async () => {
    button(root, label).click();
    await Promise.resolve();
  });
};
const type = (form: HTMLFormElement, part: string, text: string) => {
  const field = form.querySelector<HTMLInputElement>(`input[id$="-${part}"]`);
  assert.ok(field, part);
  const native:
    | { readonly set?: (this: HTMLInputElement, next: string) => void }
    | undefined = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value"
  );
  assert.ok(native?.set);
  native.set.call(field, text);
  field.dispatchEvent(new Event("input", { bubbles: true }));
};
const checkRegistration = async (form: HTMLElement) => {
  assert.deepEqual(
    [...form.querySelectorAll("dd code")].map((item) => item.textContent),
    [current]
  );
  await click(form, "Copy the redirect address");
  assert.equal(await navigator.clipboard.readText(), current);
};
const add = async (
  container: HTMLElement,
  label: string,
  name: string,
  site?: string,
  instructions: readonly string[] = []
) => {
  await click(container, label);
  const form = document.querySelector<HTMLFormElement>('[role="dialog"] form');
  assert.ok(form);
  // A service's first app needs no name to tell it from another.
  const first = form.querySelector('input[id$="-name"]') === null;
  await checkRegistration(form);
  for (const instruction of instructions) {
    assert.ok(form.textContent.includes(instruction));
  }
  act(() => {
    if (!first) {
      type(form, "name", name);
    }
    type(form, "client", `${name}-id`);
    if (site !== undefined) {
      type(form, "site", site);
    }
  });
  const save = form.querySelector("button[type=submit]")?.textContent;
  assert.ok(save !== undefined);
  await click(form, save);
  assert.ok(
    container.textContent.includes(`${name}-id`),
    document.body.textContent
  );
  // A suite of several services asks next which ones to sign in to.
  assert.equal(
    document.querySelector('[role="dialog"] form') !== null,
    save === "Save and continue"
  );
  if (save === "Save and continue") {
    await click(document, "Cancel");
  }
};
const choose = async (
  container: HTMLElement,
  service: Service,
  site?: string
) => {
  let scope = container;
  if (site !== undefined) {
    await click(container, `Connect ${suiteName(service)}`);
    const form = document.querySelector<HTMLFormElement>(
      '[role="dialog"] form'
    );
    assert.ok(form);
    act(() => {
      type(form, "site", site);
    });
    scope = form;
  }
  const trigger = scope.querySelector<HTMLElement>(
    'button[role="combobox"]:not([aria-label="Sort services by"])'
  );
  assert.ok(trigger, scope.textContent);
  await act(async () => {
    trigger.click();
    await Promise.resolve();
  });
  const options = [
    ...document.querySelectorAll<HTMLElement>('[role="option"]'),
  ];
  assert.deepEqual(
    options.map((item) => item.textContent),
    ["Automatic", `${suiteName(service)} · default`, "Home"]
  );
  const home = options.at(-1);
  assert.ok(home);
  await act(async () => {
    home.click();
    await Promise.resolve();
  });
  assert.equal(
    trigger.querySelector('[data-slot="select-value"]')?.textContent,
    "Home"
  );
  const field = trigger.closest<HTMLElement>('[data-slot="field"]');
  assert.ok(field, trigger.parentElement?.outerHTML);
  assert.ok(field.textContent.includes("Home-id"));
  assert.ok(!field.textContent.includes("Work-id"));
  await checkRegistration(field);
  if (site !== undefined) {
    await click(scope, "Cancel");
  }
};

for (const { service, more, site } of providers) {
  test(`${suiteOf(service)} manages named OAuth apps from Connections`, async () => {
    const { container } = await draw(service, more);
    assert.equal(container.querySelector("code")?.textContent, current);
    assert.equal(container.querySelector("details button"), null);
    const from = service.connecting?.app_from;
    assert.ok(from?.how !== undefined && from.url !== undefined);
    assert.ok(container.textContent.includes(from.how));
    assert.ok(
      [...container.querySelectorAll("a")].some(
        (link) => link.href === from.url
      )
    );
    const siteHelp = service.connecting?.site_from?.how;
    const instructions =
      siteHelp === undefined ? [from.how] : [from.how, siteHelp];
    await add(container, "Set up the app", "Work", site, instructions);
    await add(container, "Add another client", "Home", site, instructions);
    await choose(container, service, site);
    await click(container, "Edit Home");
    const form = document.querySelector<HTMLFormElement>(
      '[role="dialog"] form'
    );
    assert.ok(form);
    await checkRegistration(form);
    const check = form.querySelector<HTMLInputElement>("input[type=checkbox]");
    assert.ok(check);
    act(() => {
      type(form, "name", "Personal");
      check.click();
    });
    await click(form, "Save changes");
    assert.match(
      button(container, "Edit Personal").closest("li")?.textContent ?? "",
      /default/iu
    );
    await click(container, `Remove ${suiteName(service)}`);
    assert.ok(container.textContent.includes("Work-id"));
    await click(container, "Remove client");
    assert.ok(!container.textContent.includes("Work-id"));
  });
}
for (const { service } of [todoist, planetscale]) {
  test(`${service.name} can sign in without setup`, async () => {
    const { container, run } = await draw(service);
    const listed = await run(listClientsLive.handler({}));
    assert.ok(Exit.isSuccess(listed), String(listed));
    assert.deepEqual(
      listed.value.clients.map((row) => [
        row.state,
        row.redirect_uri,
        row.next_redirect_uri,
      ]),
      [["registers_itself", current, target]]
    );
    assert.doesNotMatch(container.textContent, /Set up the app/u);
    assert.ok(container.textContent.includes(`Connect ${service.name}`));
  });
}

test("changing the default protects an existing account's binding through the full page", async () => {
  const { container, run, host } = await draw(gmail.service);
  await add(container, "Set up the app", "Work");
  const stored = await run(
    Effect.gen(function* bind() {
      const [work] = (yield* listClientsLive.handler({})).clients;
      assert.ok(work?.client_ref !== undefined && work.client_id !== undefined);
      yield* saveAccount({
        service: "google",
        account: "main",
        client_ref: work.client_ref,
        client_id: work.client_id,
        identity: { id: "a", name: "Ada" },
        connected_at: "2026-03-01T09:00:00Z",
        scopes: [],
        status: "connected",
        on: { gmail: gmail.service.api.base_url },
      });
    })
  );
  assert.ok(Exit.isSuccess(stored), String(stored));
  await act(async () => {
    await host.fire("connect::accounts::on-changed");
  });
  // An account works, so how its app was set up is folded away.
  const setup = button(container, "Add another client");
  assert.ok(setup.closest("[hidden]") !== null, "the setup is folded");
  await click(container, "Sign-in setup for Google");
  assert.ok(setup.closest("[hidden]") === null, "a click unfolds it");
  await add(container, "Add another client", "Home");
  await click(container, "Edit Home");
  const form = document.querySelector<HTMLFormElement>('[role="dialog"] form');
  assert.ok(form);
  const check = form.querySelector<HTMLInputElement>("input[type=checkbox]");
  assert.ok(check);
  act(() => {
    check.click();
  });
  await click(form, "Save changes");
  assert.match(
    button(container, "Edit Home").closest("li")?.textContent ?? "",
    /Default/u
  );
  assert.match(
    button(container, "Edit Google").closest("li")?.textContent ?? "",
    /Used by main/u
  );
  assert.equal(container.querySelector('[aria-label="Remove Google"]'), null);
  await click(container, "Edit Google");
  assert.equal(
    document.querySelector<HTMLInputElement>('form input[id$="-client"]')
      ?.disabled,
    true
  );
});

test("each site keeps its own default and choices", async () => {
  const { container } = await draw(zendesk.service);
  await add(container, "Set up the app", "Work", "east");
  await add(container, "Add another client", "Home", "east");
  await add(container, "Add another client", "West", "west");
  for (const name of ["Zendesk", "West"]) {
    assert.match(
      button(container, `Edit ${name}`).closest("li")?.textContent ?? "",
      /Site default/u
    );
  }
  await choose(container, zendesk.service, "east");
});

test("without a planned address the sign-in button is available immediately", async () => {
  const { container } = await draw(planetscale.service, [], "");
  assert.equal(
    button(container, `Connect ${planetscale.service.name}`).disabled,
    false
  );
  assert.equal(container.querySelector("dd code")?.textContent, current);
});

test("optional app setup leaves automatic registration available after removal", async () => {
  const { container } = await draw(planetscale.service);
  await add(container, "Add client", "Work");
  await click(container, "Remove PlanetScale");
  await click(container, "Remove client");
  assert.equal(button(container, "Add client").disabled, false);
  assert.ok(
    container.textContent.includes(`Connect ${planetscale.service.name}`)
  );
});

test("an app added during a move shows the address sent now, and the new one after the switch", async () => {
  const { container, move } = await draw(gmail.service);
  await add(container, "Set up the app", "Work");
  const addresses = () =>
    [...container.querySelectorAll("dt")].map((label) => [
      label.textContent,
      label.nextElementSibling?.querySelector("code")?.textContent,
    ]);
  assert.deepEqual(addresses(), [["Redirect address to add", current]]);
  assert.equal(button(container, "Connect Google").disabled, false);
  await act(move);
  assert.equal(button(container, "Connect Google").disabled, false);
  assert.deepEqual(addresses(), [["Redirect address to add", target]]);
});

/** Fills a service's first app in and presses the form's one button. */
const setUp = async (container: HTMLElement, site?: string) => {
  await click(container, "Set up the app");
  const form = document.querySelector<HTMLFormElement>('[role="dialog"] form');
  assert.ok(form);
  act(() => {
    type(form, "client", "own-id");
    if (site !== undefined) {
      type(form, "site", site);
    }
  });
  await click(form, "Save and sign in");
};

/** Where a tab went, once connect has answered. */
const addressOf = async (
  tab: { readonly sent: readonly string[] } | undefined
) =>
  await vi.waitFor(() => {
    const [address] = tab?.sent ?? [];
    assert.ok(address !== undefined, "the tab went to the provider");
    return new URL(address);
  });

for (const { service, site, host } of [
  { service: zoho.service, site: "zoho.eu", host: "accounts.zoho.eu" },
  { service: forge, site: "code.example.org", host: "code.example.org" },
  { service: miro.service, site: undefined, host: "miro.com" },
]) {
  test(`one press saves ${suiteName(service)}'s app and signs in, asking nothing twice`, async () => {
    const { container, prompts, tabs } = await draw(service);
    await setUp(container, site);
    assert.equal(tabs.length, 1);
    const consent = await addressOf(tabs[0]);
    assert.equal(consent.host, host);
    assert.equal(consent.searchParams.get("client_id"), "own-id");
    assert.equal(consent.searchParams.get("redirect_uri"), current);
    assert.equal(tabs[0]?.opener, null);
    assert.equal(tabs[0].closed, false);
    assert.deepEqual(prompts, []);
    // The app is no account: it stays behind the line that says how signing in is set up.
    const app = button(container, `Edit ${suiteName(service)}`);
    assert.ok(app.closest("[hidden]") !== null);
  });

  test(`an app of ${suiteName(service)} saved before needs one press more, and no address again`, async () => {
    const { container, prompts, tabs } = await draw(service);
    await setUp(container, site);
    await click(
      container,
      `Stop waiting for the ${suiteName(service)} sign-in`
    );
    const at = site === undefined ? "" : ` at ${site}`;
    assert.ok(
      container.textContent.includes(`The app is saved. Now sign in${at}`),
      container.textContent
    );
    await click(container, `Connect ${suiteName(service)}`);
    assert.equal(document.querySelector('[role="dialog"]'), null);
    assert.equal(tabs.length, 2);
    const consent = await addressOf(tabs[1]);
    assert.equal(consent.host, host);
    assert.deepEqual(prompts, []);
  });
}

test("a tab opened for a sign-in that cannot start is closed, and the app stays saved", async () => {
  const { container, tabs } = await draw(spotify.service);
  await setUp(container);
  await vi.waitFor(() => {
    assert.deepEqual(
      tabs.map(({ closed, sent }) => ({ closed, sent })),
      [{ closed: true, sent: [] }]
    );
  });
  assert.match(container.textContent, /The app is saved\. Now sign in/u);
  assert.equal(button(container, "Connect Spotify").disabled, false);
});

test("a site that is none is said before anything is sent, and the secret stays", async () => {
  const { container, tabs } = await draw(zoho.service);
  await click(container, "Set up the app");
  const form = document.querySelector<HTMLFormElement>('[role="dialog"] form');
  assert.ok(form);
  const secret = form.querySelector<HTMLInputElement>("input[type=password]");
  assert.ok(secret);
  act(() => {
    type(form, "client", "own-id");
    type(form, "site", "Europe");
    type(form, "secret", "pasted-once");
  });
  await click(form, "Save and sign in");
  assert.match(form.textContent, /Enter just the host name, such as zoho\.eu/u);
  assert.equal(secret.value, "pasted-once");
  assert.equal(tabs.length, 0);
});

test("a save that fails closes the tab it opened, and starts nothing", async () => {
  const { container, tabs } = await draw(forge);
  // Well formed, and refused by connect: its own host is never a site.
  await setUp(container, "now.example.com");
  await vi.waitFor(() => {
    assert.deepEqual(
      tabs.map(({ closed, sent }) => ({ closed, sent })),
      [{ closed: true, sent: [] }]
    );
  });
  assert.equal(button(container, "Set up the app").disabled, false);
});

/** Miro after its sign-in moved: an account, and an app that belongs to the address before. */
const moved = async () => {
  const page = await draw(miro.service);
  await setUp(page.container);
  const { auth } = miro.service;
  assert.ok(auth.type === "oauth2");
  const stored = await page.run(
    Effect.gen(function* movesAway() {
      const [app] = (yield* listClientsLive.handler({})).clients;
      assert.ok(app?.client_ref !== undefined && app.client_id !== undefined);
      yield* saveAccount({
        service: "miro",
        account: "work",
        client_ref: app.client_ref,
        client_id: app.client_id,
        identity: { id: "a", name: "Ada" },
        connected_at: "2026-03-01T09:00:00Z",
        scopes: [],
        status: "connected",
        on: { miro: miro.service.api.base_url },
      });
      yield* services.set("miro", {
        ...miro.service,
        auth: {
          ...auth,
          issuer: "https://new.example.com",
          token_endpoint: "https://new.example.com/token",
        },
      });
    })
  );
  assert.ok(Exit.isSuccess(stored), String(stored));
  await act(async () => {
    await page.host.fire("connect::services::register");
    await page.host.fire("connect::accounts::on-changed");
  });
  return page;
};

test("a row with an account only saves a new app, under a name of its own, and signs nobody in", async () => {
  const { container, tabs } = await moved();
  const before = tabs.length;
  await click(container, "Set up the app");
  const form = document.querySelector<HTMLFormElement>('[role="dialog"] form');
  assert.ok(form);
  // The app of the earlier address still has the service's name.
  act(() => {
    type(form, "name", "Miro new");
    type(form, "client", "new-id");
  });
  await click(form, "Add client");
  assert.ok(container.textContent.includes("new-id"));
  assert.equal(tabs.length, before);
});

test("an app given in another tab closes the form here and asks nothing", async () => {
  const { container, host, run } = await draw(gmail.service, [drive.service]);
  await click(container, "Set up the app");
  assert.ok(document.querySelector('[role="dialog"] form'));
  const elsewhere = await run(
    addClientLive.handler({
      client_id: "other",
      name: "Other",
      suite: "google",
    })
  );
  assert.ok(Exit.isSuccess(elsewhere), String(elsewhere));
  await act(async () => {
    await host.fire("connect::services::register");
  });
  await vi.waitFor(() => {
    assert.equal(document.querySelector('[role="dialog"] form'), null);
  });
});
