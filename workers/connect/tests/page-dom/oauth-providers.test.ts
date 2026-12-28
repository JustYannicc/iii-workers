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
const offers = (root: ParentNode, label: string) =>
  [...root.querySelectorAll("button")].some(
    (item) => (item.getAttribute("aria-label") ?? item.textContent) === label
  );
const click = async (root: ParentNode, label: string) => {
  await act(async () => {
    button(root, label).click();
    await Promise.resolve();
  });
};
const dialog = () => {
  const found = document.querySelector<HTMLElement>('[role="dialog"]');
  assert.ok(found, "the dialog is open");
  return found;
};
/** The dialog's field with this label. */
const field = (label: string) => {
  const found = [...dialog().querySelectorAll("label")].find(
    ({ textContent }) => textContent === label
  );
  const input = dialog().querySelector<HTMLInputElement>(
    `[id="${found?.htmlFor ?? ""}"]`
  );
  assert.ok(input, label);
  return input;
};
const type = (label: string, text: string) => {
  const input = field(label);
  const native:
    | { readonly set?: (this: HTMLInputElement, next: string) => void }
    | undefined = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value"
  );
  assert.ok(native?.set);
  native.set.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};
const siteLabel = (service: Service) => {
  assert.ok(service.site !== undefined);
  return service.site.name;
};
const addAccount = (service: Service) =>
  `Add account for ${suiteName(service)}`;

/** The address to allow stands in the form, to copy. */
const checkRegistration = async () => {
  assert.deepEqual(
    [...dialog().querySelectorAll("code")].map((item) => item.textContent),
    [current]
  );
  await click(dialog(), "Copy the redirect address");
  assert.equal(await navigator.clipboard.readText(), current);
};
/** Fills the open form of a new app in and saves it. */
const fillApp = async (service: Service, clientId: string, site?: string) => {
  act(() => {
    type("Client ID", clientId);
    if (site !== undefined) {
      type(siteLabel(service), site);
    }
  });
  const save = dialog().querySelector("button[type=submit]")?.textContent;
  assert.ok(save !== undefined);
  await click(dialog(), save);
};
/** The dropdown of the open dialog, opened: what it offers, by name. */
const openApps = async () => {
  const trigger = field("OAuth app");
  await act(async () => {
    trigger.click();
    await Promise.resolve();
  });
  return {
    names: [...document.querySelectorAll('[role="option"]')].map(
      (item) => item.querySelector("span")?.textContent
    ),
    pick: async (name: string) => {
      const option = [
        ...document.querySelectorAll<HTMLElement>('[role="option"]'),
      ].find((item) => item.querySelector("span")?.textContent === name);
      assert.ok(option, name);
      await act(async () => {
        option.click();
        await Promise.resolve();
      });
    },
    trigger,
  };
};
const listed = (container: HTMLElement, name: string) => {
  const row = button(container, `Edit ${name}`).closest("li");
  assert.ok(row);
  return row.textContent;
};

for (const { service, more, site } of providers) {
  test(`${suiteOf(service)} manages its OAuth apps from the dialog and from their own view`, async () => {
    const name = suiteName(service);
    const { container, prompts } = await draw(service, more);
    await click(container, addAccount(service));
    // None yet: the form is there at once, with where the app is made and the address to allow.
    await checkRegistration();
    const from = service.connecting?.app_from;
    assert.ok(from?.how !== undefined && from.url !== undefined);
    assert.ok(dialog().textContent.includes(from.how));
    assert.ok(
      [...dialog().querySelectorAll("a")].some((link) => link.href === from.url)
    );
    const siteHelp = service.connecting?.site_from?.how;
    if (siteHelp !== undefined) {
      assert.ok(dialog().textContent.includes(siteHelp));
    }
    const secretless = from.no_secret === true;
    assert.equal(/secret/iu.test(dialog().textContent), !secretless);
    await fillApp(service, "Work-id", site);
    await click(dialog(), "Cancel");

    // A second one from the dropdown is picked, and the sign-in goes on in the same dialog.
    await click(container, addAccount(service));
    if (site !== undefined) {
      act(() => {
        type(siteLabel(service), site);
      });
    }
    const first = await openApps();
    assert.deepEqual(first.names, [`${name} app`]);
    await click(document, "Add OAuth app");
    await checkRegistration();
    await fillApp(service, "Home-id");
    assert.match(
      field("OAuth app").textContent,
      new RegExp(`${name} app 2`, "u")
    );
    assert.ok(offers(dialog(), "Sign in"));
    const both = await openApps();
    assert.deepEqual(both.names, [`${name} app`, `${name} app 2`]);
    await both.pick(`${name} app`);
    assert.equal(both.trigger.textContent, `${name} app`);
    await click(dialog(), "Cancel");

    // The other place that lists them edits, says which one new accounts use, and removes.
    await click(container, "OAuth apps");
    await click(container, `Edit ${name} app 2`);
    assert.equal(field("Client ID").value, "Home-id");
    if (secretless) {
      assert.doesNotMatch(dialog().textContent, /secret/iu);
    } else {
      assert.equal(field("Client Secret").value, "");
    }
    const check = dialog().querySelector<HTMLInputElement>(
      "input[type=checkbox]"
    );
    assert.ok(check);
    act(() => {
      type("Name", "Personal");
      check.click();
    });
    await click(dialog(), "Save");
    assert.equal(document.querySelector('[role="dialog"]'), null);
    assert.match(
      listed(container, "Personal"),
      /Home-id.*New accounts use it/u
    );
    assert.doesNotMatch(listed(container, `${name} app`), /New accounts/u);
    // Nothing is missing from an app that needs no secret.
    assert.equal(
      listed(container, `${name} app`).includes("No secret saved"),
      !secretless
    );
    await click(container, `Remove ${name} app`);
    assert.ok(container.textContent.includes("Work-id"), "asked first");
    // None was saved, so none stays.
    assert.ok(dialog().textContent.includes(`The app stays at ${name}.`));
    await click(dialog(), "Remove");
    assert.ok(!container.textContent.includes("Work-id"));
    assert.deepEqual(prompts, []);
  });
}
for (const { service } of [todoist, planetscale]) {
  test(`${service.name} can sign in without setup`, async () => {
    const { container, run } = await draw(service);
    const answer = await run(listClientsLive.handler({}));
    assert.ok(Exit.isSuccess(answer), String(answer));
    assert.deepEqual(
      answer.value.clients.map((row) => [
        row.state,
        row.redirect_uri,
        row.next_redirect_uri,
      ]),
      [["registers_itself", current, target]]
    );
    await click(container, addAccount(service));
    assert.equal(field("OAuth app").textContent, "Automatic");
    assert.doesNotMatch(dialog().textContent, /Client ID/u);
    assert.equal(button(dialog(), "Sign in").disabled, false);
  });
}

test("changing the default protects an existing account's binding through the full page", async () => {
  const { container, run, host } = await draw(gmail.service);
  await click(container, addAccount(gmail.service));
  await fillApp(gmail.service, "Work-id");
  await click(dialog(), "Cancel");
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
  await click(container, "OAuth apps");
  await click(container, "Add OAuth app for Google");
  await fillApp(gmail.service, "Home-id");
  await click(container, "Edit Google app 2");
  const check = dialog().querySelector<HTMLInputElement>(
    "input[type=checkbox]"
  );
  assert.ok(check);
  act(() => {
    check.click();
  });
  await click(dialog(), "Save");
  assert.match(listed(container, "Google app 2"), /New accounts use it/u);
  assert.match(listed(container, "Google app"), /Ada/u);
  assert.equal(offers(container, "Remove Google app"), false);
  await click(container, "Edit Google app");
  assert.equal(field("Client ID").disabled, true);
  await click(dialog(), "Save");
  assert.match(listed(container, "Google app"), /Work-id/u);
  // The account keeps its app, and a new one gets the default.
  await click(container, "Accounts");
  await click(container, addAccount(gmail.service));
  assert.equal(field("OAuth app").textContent, "Google app 2");
  await click(dialog(), "Cancel");
  await click(container, "More for Ada");
  const change = [
    ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
  ].find(({ textContent }) => textContent === "Change OAuth app");
  assert.ok(change);
  await act(async () => {
    change.click();
    await Promise.resolve();
  });
  assert.equal(field("OAuth app").textContent, "Google app");
});

test("each site keeps its own default and choices", async () => {
  const { container } = await draw(zendesk.service);
  await click(container, "OAuth apps");
  const addAt = async (clientId: string, site: string) => {
    await click(container, "Add OAuth app for Zendesk");
    await fillApp(zendesk.service, clientId, site);
  };
  await addAt("Work-id", "east");
  await addAt("Home-id", "east");
  await addAt("West-id", "west");
  assert.match(
    listed(container, "Zendesk app"),
    /east.*Work-id.*New accounts use it/u
  );
  assert.doesNotMatch(listed(container, "Zendesk app 2"), /New accounts/u);
  assert.match(
    listed(container, "Zendesk app 3"),
    /west.*West-id.*New accounts use it/u
  );
  await click(container, "Accounts");
  await click(container, addAccount(zendesk.service));
  // With no site given there is nothing to pick yet, only to add.
  const none = await openApps();
  assert.deepEqual(none.names, []);
  for (const [site, names] of [
    ["west", ["Zendesk app 3"]],
    ["east", ["Zendesk app", "Zendesk app 2"]],
  ] as const) {
    act(() => {
      type(siteLabel(zendesk.service), site);
    });
    assert.equal(field("OAuth app").textContent, names[0]);
    assert.deepEqual(
      [...document.querySelectorAll('[role="option"]')].map(
        (item) => item.querySelector("span")?.textContent
      ),
      names
    );
  }
  // A site with no app yet asks for one, with the site filled in.
  act(() => {
    type(siteLabel(zendesk.service), "north");
  });
  await click(dialog(), "Continue");
  assert.equal(field(siteLabel(zendesk.service)).value, "north");
  assert.equal(field("Client ID").value, "");
});

test("without a planned address the sign-in is available immediately", async () => {
  const { container } = await draw(planetscale.service, [], "");
  await click(container, addAccount(planetscale.service));
  assert.equal(button(dialog(), "Sign in").disabled, false);
  await openApps();
  await click(document, "Add OAuth app");
  await checkRegistration();
});

test("optional app setup leaves automatic registration available after removal", async () => {
  const { container } = await draw(planetscale.service);
  await click(container, addAccount(planetscale.service));
  await openApps();
  await click(document, "Add OAuth app");
  await fillApp(planetscale.service, "Work-id");
  assert.equal(field("OAuth app").textContent, "PlanetScale app");
  await click(dialog(), "Cancel");
  await click(container, "OAuth apps");
  await click(container, "Remove PlanetScale app");
  await click(dialog(), "Remove");
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    assert.ok(!container.textContent.includes("Work-id"));
  });
  await click(container, addAccount(planetscale.service));
  assert.equal(field("OAuth app").textContent, "Automatic");
});

test("an app added during a move shows the address sent now, and the new one after the switch", async () => {
  const { container, move } = await draw(gmail.service);
  await click(container, addAccount(gmail.service));
  await checkRegistration();
  await fillApp(gmail.service, "Work-id");
  await click(dialog(), "Cancel");
  await click(container, addAccount(gmail.service));
  // It was given beside that address, which says nothing of what the service allows.
  assert.match(
    dialog().textContent,
    new RegExp(`must allow this redirect address: ${current}`, "u")
  );
  assert.match(
    dialog().textContent,
    /In the app at Google: your OAuth client, then Authorized redirect URIs\./u
  );
  assert.equal(button(dialog(), "Sign in").disabled, false);
  await act(move);
  assert.equal(button(dialog(), "Sign in").disabled, false);
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    assert.match(
      dialog().textContent,
      new RegExp(`redirect address: ${target}`, "u")
    );
  });
  assert.deepEqual(
    [...dialog().querySelectorAll("code")].map((item) => item.textContent),
    [target]
  );
});

/** Fills a service's first app in and presses the form's one button. */
const setUp = async (
  container: HTMLElement,
  service: Service,
  site?: string
) => {
  await click(container, addAccount(service));
  assert.ok(offers(dialog(), "Save and sign in"));
  await fillApp(service, "own-id", site);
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
    await setUp(container, service, site);
    assert.equal(tabs.length, 1);
    const consent = await addressOf(tabs[0]);
    assert.equal(consent.host, host);
    assert.equal(consent.searchParams.get("client_id"), "own-id");
    assert.equal(consent.searchParams.get("redirect_uri"), current);
    assert.equal(tabs[0]?.opener, null);
    assert.equal(tabs[0].closed, false);
    assert.deepEqual(prompts, []);
    assert.match(dialog().textContent, /in the tab that opened/u);
    // The app is no account: the row has none, and the app is in its own view.
    assert.equal(offers(container, `Edit ${suiteName(service)} app`), false);
    await click(dialog(), "Cancel");
    await click(container, "OAuth apps");
    assert.match(
      listed(container, `${suiteName(service)} app`),
      /No accounts yet/u
    );
  });

  test(`an app of ${suiteName(service)} saved before needs one press more, and says the address it must allow`, async () => {
    const { container, prompts, tabs } = await draw(service);
    await setUp(container, service, site);
    await click(dialog(), "Cancel");
    await click(container, addAccount(service));
    assert.equal(field("OAuth app").textContent, `${suiteName(service)} app`);
    if (site !== undefined) {
      assert.equal(field(siteLabel(service)).value.length > 0, true);
    }
    assert.match(
      dialog().textContent,
      new RegExp(`must allow this redirect address: ${current}`, "u")
    );
    const way = service.connecting?.app_from?.redirect_in;
    assert.ok(
      dialog().textContent.includes(
        way === undefined
          ? `Add it in the app's settings at ${suiteName(service)}, under the callback or redirect addresses.`
          : `In the app at ${suiteName(service)}: ${way}.`
      )
    );
    await click(dialog(), "Sign in");
    assert.equal(tabs.length, 2);
    const consent = await addressOf(tabs[1]);
    assert.equal(consent.host, host);
    assert.deepEqual(prompts, []);
  });
}

test("a tab opened for a sign-in that cannot start is closed, and the app stays saved", async () => {
  const { container, tabs } = await draw(spotify.service);
  await setUp(container, spotify.service);
  await vi.waitFor(() => {
    assert.deepEqual(
      tabs.map(({ closed, sent }) => ({ closed, sent })),
      [{ closed: true, sent: [] }]
    );
  });
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    assert.ok(dialog().querySelector('[role="alert"]'), "why is said");
  });
  assert.equal(field("OAuth app").textContent, "Spotify app");
  assert.equal(button(dialog(), "Sign in").disabled, false);
});

test("a site that is none is said before anything is sent, and the secret stays", async () => {
  const { container, tabs } = await draw(zoho.service);
  await click(container, addAccount(zoho.service));
  const secret = field("Client Secret");
  assert.equal(secret.type, "password");
  act(() => {
    type("Client ID", "own-id");
    type(siteLabel(zoho.service), "Europe");
    type("Client Secret", "pasted-once");
  });
  await click(dialog(), "Save and sign in");
  assert.match(
    dialog().textContent,
    /Enter just the host name, such as zoho\.eu/u
  );
  assert.equal(secret.value, "pasted-once");
  assert.equal(tabs.length, 0);
});

test("a save that fails closes the tab it opened, and starts nothing", async () => {
  const { container, tabs } = await draw(forge);
  // Well formed, and refused by connect: its own host is never a site.
  await setUp(container, forge, "now.example.com");
  await vi.waitFor(() => {
    assert.deepEqual(
      tabs.map(({ closed, sent }) => ({ closed, sent })),
      [{ closed: true, sent: [] }]
    );
  });
  // The form is still there with what was typed, and why.
  assert.ok(dialog().querySelector('[role="alert"]'));
  assert.equal(field("Client ID").value, "own-id");
  assert.equal(button(dialog(), "Save and sign in").disabled, false);
});

/** An account that signed in through Miro's one app, and the page once it shows it. */
const signedInAda = async ({
  container,
  host,
  run,
}: Pick<Awaited<ReturnType<typeof draw>>, "container" | "host" | "run">) => {
  const stored = await run(
    Effect.gen(function* connected() {
      const [app] = (yield* listClientsLive.handler({})).clients;
      assert.ok(app?.client_ref !== undefined && app.client_id !== undefined);
      yield* saveAccount({
        account: "main",
        client_id: app.client_id,
        client_ref: app.client_ref,
        connected_at: "2026-03-01T09:00:00Z",
        identity: { id: "a", name: "Ada" },
        on: { miro: miro.service.api.base_url },
        scopes: [],
        service: "miro",
        status: "connected",
      });
    })
  );
  assert.ok(Exit.isSuccess(stored), String(stored));
  await act(async () => {
    await host.fire("connect::accounts::on-changed");
  });
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    assert.match(container.textContent, /Ada/u);
  });
};

test("an app says the address it must allow until an account came back through it", async () => {
  const { container, host, run } = await draw(miro.service);
  await setUp(container, miro.service);
  await click(dialog(), "Cancel");
  await click(container, addAccount(miro.service));
  assert.match(
    dialog().textContent,
    /must allow this redirect address: .*In the app at Miro: Redirect URI for OAuth2\.0\./u
  );
  await click(dialog(), "Cancel");
  await signedInAda({ container, host, run });
  await click(container, addAccount(miro.service));
  assert.equal(field("OAuth app").textContent, "Miro app");
  assert.doesNotMatch(dialog().textContent, /must allow/u);
});

test("where an app holds one account, another one gets the form of an app of its own", async () => {
  const { service } = miro;
  const { container, host, run } = await draw({
    ...service,
    connecting: { ...service.connecting, app_per_account: true },
  });
  await setUp(container, service);
  await click(dialog(), "Cancel");
  // Nobody uses the first app yet, so it is picked.
  await click(container, addAccount(service));
  assert.equal(field("OAuth app").textContent, "Miro app");
  await click(dialog(), "Cancel");
  await signedInAda({ container, host, run });
  await click(container, addAccount(service));
  await checkRegistration();
  assert.match(dialog().textContent, /Each Miro account needs an OAuth app/u);
  await fillApp(service, "second-id");
  assert.equal(field("OAuth app").textContent, "Miro app 2");
  // Nothing asks what to call the account.
  assert.deepEqual(
    [...dialog().querySelectorAll("label")].map((item) => item.textContent),
    ["OAuth app"]
  );
});

/** Miro after its sign-in moved: an account, and an app that belongs to the address before. */
const moved = async () => {
  const page = await draw(miro.service);
  await setUp(page.container, miro.service);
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
  await click(dialog(), "Cancel");
  await act(async () => {
    await page.host.fire("connect::services::register");
    await page.host.fire("connect::accounts::on-changed");
  });
  return page;
};

test("a row with an account only saves a new app, under a name of its own, and signs nobody in", async () => {
  const { container, tabs } = await moved();
  const before = tabs.length;
  await click(container, addAccount(miro.service));
  assert.equal(offers(dialog(), "Save and sign in"), false);
  await fillApp(miro.service, "new-id");
  assert.equal(tabs.length, before);
  // The app of the earlier address still has the first name, and is not offered.
  const { names } = await openApps();
  assert.deepEqual(names, ["Miro app 2"]);
  await click(dialog(), "Cancel");
  await click(container, "OAuth apps");
  assert.match(listed(container, "Miro app 2"), /new-id/u);
  assert.match(listed(container, "Miro app"), /earlier sign-in address/u);
});

test("an app given in another tab closes the form here and asks nothing", async () => {
  const { container, host, run, tabs } = await draw(gmail.service, [
    drive.service,
  ]);
  await click(container, addAccount(gmail.service));
  assert.equal(field("Client ID").value, "");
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
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    assert.doesNotMatch(dialog().textContent, /Client ID/u);
  });
  assert.equal(field("OAuth app").textContent, "Other");
  assert.equal(tabs.length, 0);
});
