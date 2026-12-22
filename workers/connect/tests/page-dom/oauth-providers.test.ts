// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { act } from "react";
import { test } from "vitest";

import { service as confluence } from "../../../confluence/src/service.ts";
import { service as gitlab } from "../../../gitlab/src/service.ts";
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
import { saveAccount, suiteName, suiteOf } from "../../src/accounts.ts";
import type { Service } from "../../src/contracts.ts";
import { listClientsLive } from "../../src/oauth-client-list.ts";
import { current, draw, target } from "./oauth-page.ts";

const providers = [
  { service: jira.service, more: [confluence.service] },
  { service: gitlab.service, site: "gitlab.com" },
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
    [current, target]
  );
  await click(form, "Copy the redirect address");
  assert.equal(await navigator.clipboard.readText(), current);
  await click(form, "Copy the planned redirect address");
  assert.equal(await navigator.clipboard.readText(), target);
  assert.match(form.textContent, /Not in use yet/u);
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
  await checkRegistration(form);
  for (const instruction of instructions) {
    assert.ok(form.textContent.includes(instruction));
  }
  act(() => {
    type(form, "name", name);
    type(form, "client", `${name}-id`);
    if (site !== undefined) {
      type(form, "site", site);
    }
  });
  await click(form, "Add client");
  assert.ok(
    container.textContent.includes(`${name}-id`),
    document.body.textContent
  );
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
  const trigger = scope.querySelector<HTMLElement>('[role="combobox"]');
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
    ["Automatic", "Work · default", "Home"]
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
    await click(container, "Remove Work");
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
    button(container, "Edit Work").closest("li")?.textContent ?? "",
    /Used by main/u
  );
  assert.equal(container.querySelector('[aria-label="Remove Work"]'), null);
  await click(container, "Edit Work");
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
  for (const name of ["Work", "West"]) {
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
  assert.doesNotMatch(container.textContent, /Not in use yet|After the move/u);
  assert.equal(container.querySelector("dd code")?.textContent, current);
});

test("optional app setup leaves automatic registration available after removal", async () => {
  const { container } = await draw(planetscale.service);
  await add(container, "Add client", "Work");
  await click(container, "Remove Work");
  await click(container, "Remove client");
  assert.equal(button(container, "Add client").disabled, false);
  assert.ok(
    container.textContent.includes(`Connect ${planetscale.service.name}`)
  );
});

test("an app added during a move keeps sign-in history separate from registration after the switch", async () => {
  const { container, move } = await draw(gmail.service);
  await add(container, "Set up the app", "Work");
  const addresses = () =>
    [...container.querySelectorAll("dt")].map((label) => [
      label.textContent,
      label.nextElementSibling?.querySelector("code")?.textContent,
    ]);
  assert.deepEqual(addresses(), [
    ["Now", current],
    ["After the move", target],
    ["Sign-in address at setup", current],
  ]);
  assert.equal(button(container, "Connect Google").disabled, false);
  assert.match(container.textContent, /Not in use yet/u);
  await act(move);
  assert.equal(button(container, "Connect Google").disabled, false);
  assert.deepEqual(addresses(), [
    ["Now", target],
    ["Sign-in address at setup", current],
  ]);
  assert.match(container.textContent, /sign-in address has since changed/u);
  assert.match(container.textContent, /no edit is needed/u);
  assert.doesNotMatch(container.textContent, /Wait until|After the move/u);
});
