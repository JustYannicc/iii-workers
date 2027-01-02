// @vitest-environment happy-dom
// The one form of an OAuth app: where it is made and what to allow there for a new one, and only
// what can change for one that is there.
import assert from "node:assert/strict";

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test } from "vitest";

import { sample } from "../../ui/fixtures/sample.ts";
import { appForPage } from "../../ui/src/actions.ts";
import { AppForm } from "../../ui/src/one-flow/app-form.tsx";
import type { App, AppGiven, Service } from "../../ui/src/one-flow/service.ts";
import { appInputFrom } from "../../ui/src/one-flow/to-connect.ts";
import { suitesOf } from "../../ui/src/suites.ts";
import { type } from "./flow-dom.ts";
import { broadcast, heldNow } from "./named-world.ts";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const URL = "https://dev.example.com/apps";
const HOW = "Register Your Application. Then Manage, New Secret.";
const REDIRECT = "https://engine.example.com/connect/callback";
const service: Service = {
  appFrom: { how: HOW, url: URL },
  id: "board",
  kind: "oauth",
  name: "Board",
  redirect: REDIRECT,
};
const app: App = {
  accounts: [{ details: [], id: "ada", tag: "Ada" }],
  clientId: "work-client",
  inUse: true,
  name: "Work",
  noSecret: true,
  redirect: REDIRECT,
  ref: "work",
  service: "board",
};

const draw = (editing: App | undefined, of: Service = service) => {
  const saved: AppGiven[] = [];
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  act(() => {
    root.render(
      createElement(AppForm, {
        editing,
        formId: "app",
        onSave: (given) => {
          saved.push(given);
        },
        others: true,
        service: of,
      })
    );
  });
  const field = (label: string) => {
    const found = [...container.querySelectorAll("label")].find(
      ({ textContent }) => textContent === label
    );
    const input = container.querySelector(`[id="${found?.htmlFor ?? ""}"]`);
    assert.ok(input instanceof HTMLInputElement, label);
    return input;
  };
  const save = () => {
    act(() => {
      container.querySelector("form")?.requestSubmit();
    });
    return container.querySelector('[role="alert"]')?.textContent;
  };
  return { container, field, save, saved };
};

test("a new app says how it is made and which address it has to allow", () => {
  const { container } = draw(undefined);
  assert.equal(container.querySelector("a")?.href, URL);
  assert.ok(container.textContent.includes(HOW));
  assert.equal(container.querySelector("code")?.textContent, REDIRECT);
  // A service that says nothing itself still has what to do with the address.
  const { appFrom: _said, ...quiet } = service;
  assert.match(
    draw(undefined, quiet).container.textContent,
    /Add the address below to the app's allowed redirect or callback URLs\./u
  );
});

test("an app that is there keeps its link and address, and asks for no fresh secret", () => {
  const { container, field, save, saved } = draw(app);
  assert.equal(container.querySelector("a")?.href, URL);
  assert.doesNotMatch(container.textContent, /Register Your|New Secret/u);
  assert.equal(container.querySelector("code")?.textContent, REDIRECT);
  assert.equal(field("Client ID").disabled, true);
  assert.equal(field("Client Secret").value, "");
  assert.equal(field("Client Secret").placeholder, "None saved");
  type(field("Name"), "Company");
  assert.equal(save(), undefined);
  assert.deepEqual(saved, [
    { clientId: "work-client", name: "Company", secret: "" },
  ]);
  const { noSecret: _none, ...withSecret } = app;
  assert.equal(
    draw(withSecret).field("Client Secret").placeholder,
    "Leave empty to keep it"
  );
});

test("a service whose apps have no secret is asked for the client ID alone", () => {
  const secretless: Service = {
    ...service,
    appFrom: { how: "Make a public client.", noSecret: true, url: URL },
  };
  const made = draw(undefined, secretless);
  assert.doesNotMatch(made.container.textContent, /secret/iu);
  type(made.field("Client ID"), "public-client");
  assert.equal(made.save(), undefined);
  assert.deepEqual(made.saved, [{ clientId: "public-client", secret: "" }]);

  const { noSecret: _none, ...known } = app;
  const kept = draw({ ...known, needsNoSecret: true }, secretless);
  assert.doesNotMatch(kept.container.textContent, /secret/iu);
  // One given with a secret before can still get another.
  assert.equal(
    draw(known, secretless).field("Client Secret").placeholder,
    "Leave empty to keep it for this Client ID"
  );
});

test("an app's name follows the allowed characters, and a wrong one costs no pasted secret", () => {
  const { field, save, saved } = draw(app);
  type(field("Client Secret"), "pasted-once");
  type(field("Name"), "");
  assert.equal(save(), "Give the app a name.");
  type(field("Name"), "Work/");
  assert.match(save() ?? "", /Use up to 48 letters/u);
  assert.equal(field("Client Secret").value, "pasted-once");
  assert.deepEqual(saved, []);
});

test("a name typed for an app goes when the console goes on a stream, and the old one isn't saved for it", async () => {
  const typed = draw(app);
  const untouched = draw(app);
  type(typed.field("Name"), "ada@exam");
  await broadcast();
  assert.equal(heldNow().includes("ada@exam"), false);
  assert.equal(untouched.field("Name").value, "Work");
  assert.equal(typed.field("Name").value, "");
  assert.equal(typed.save(), "Give the app a name.");
  assert.deepEqual(typed.saved, []);
  type(typed.field("Name"), "Company");
  typed.save();
  assert.deepEqual(
    typed.saved.map(({ name }) => name),
    ["Company"]
  );
});

test("an app of an address the service left can be edited, with nothing to allow or make default", () => {
  const { container } = draw({ ...app, outdated: true });
  assert.match(container.textContent, /no longer signs in at/u);
  assert.equal(container.querySelector("code"), null);
  assert.equal(container.querySelector("a"), null);
  assert.equal(container.querySelector("input[type=checkbox]"), null);
});

test("a form that opens filled in says so, and folds the address nobody has to copy", () => {
  const newUrl = `${URL}?new_app=1`;
  const of = { ...service, appFrom: { how: HOW, newUrl, url: URL } };
  const { container } = draw(undefined, of);
  assert.equal(container.querySelector("a")?.href, newUrl);
  assert.match(
    container.textContent,
    /The name, the rights and the redirect address are filled in already\. Register Your Application\./u
  );
  assert.equal(container.querySelector("details")?.open, false);
  // One that is there is opened in the list of apps, not made again.
  assert.equal(draw(app, of).container.querySelector("a")?.href, URL);
});

test("a link to the app the person has reads otherwise than one to the form for a new app", () => {
  const newUrl = `${URL}?new=1`;
  const of = { ...service, appFrom: { newUrl, url: URL } };
  const linkOf = (editing: App | undefined) => {
    const link = draw(editing, of).container.querySelector("a");
    return [link?.href, link?.textContent.trim()];
  };
  assert.deepEqual(linkOf(undefined), [newUrl, "Make the app at Board"]);
  assert.deepEqual(linkOf(app), [URL, "Find your app at Board"]);
});

test("a guide is never said to be where the person finds their app", () => {
  const guide = "https://help.example.com/oauth";
  const link = draw(app, {
    ...service,
    appFrom: { url: guide },
  }).container.querySelector("a");
  assert.equal(link?.href, guide);
  assert.equal(link?.textContent.trim(), "Where to get the app");
});

const FOR_AGENTS = {
  ...app,
  agents: {
    clientId: "agents-client",
    how: "Make a second one in the same project.",
    secretSet: true,
  },
};

test("the part for agents is there only for an app that may have one, and closed", () => {
  assert.ok(!draw(app).container.textContent.includes("For agents"));
  assert.ok(!draw(undefined).container.textContent.includes("For agents"));
  const { container, field } = draw(FOR_AGENTS);
  const part = [...container.querySelectorAll("details")].find((each) =>
    each.textContent.includes("For agents")
  );
  assert.equal(part?.open, false);
  assert.ok(part.textContent.includes(FOR_AGENTS.agents.how));
  assert.equal(field("Client ID for agents").value, "agents-client");
  // A secret that is there is never shown.
  assert.equal(field("Client Secret for agents").value, "");
  assert.equal(
    field("Client Secret for agents").placeholder,
    "Leave empty to keep it"
  );
});

test("what was not typed for agents is not sent, and a secret goes with its id", () => {
  const untouched = draw(FOR_AGENTS);
  assert.equal(untouched.save(), undefined);
  assert.equal(untouched.saved[0]?.agents, undefined);

  const rotated = draw(FOR_AGENTS);
  type(rotated.field("Client Secret for agents"), "new-agents-secret");
  assert.equal(rotated.save(), undefined);
  assert.deepEqual(rotated.saved[0]?.agents, {
    clientId: "agents-client",
    secret: "new-agents-secret",
  });
  assert.equal(rotated.saved[0].secret, "");
  assert.equal(rotated.field("Client Secret for agents").value, "");

  const { agents: _set, ...none } = FOR_AGENTS;
  const first = draw({
    ...none,
    agents: { how: FOR_AGENTS.agents.how, secretSet: false },
  });
  type(first.field("Client Secret"), "the-apps-secret");
  type(first.field("Client Secret for agents"), "a-secret");
  assert.equal(first.save(), "Give the Client ID for agents too.");
  assert.deepEqual(first.saved, []);
  // Neither has to be pasted again for that.
  assert.equal(first.field("Client Secret").value, "the-apps-secret");
  assert.equal(first.field("Client Secret for agents").value, "a-secret");
  type(first.field("Client ID for agents"), "agents-client");
  assert.equal(first.save(), undefined);
  assert.deepEqual(
    first.saved.map(({ agents, secret }) => ({ agents, secret })),
    [
      {
        agents: { clientId: "agents-client", secret: "a-secret" },
        secret: "the-apps-secret",
      },
    ]
  );
});

test("a client for agents is not saved without a secret of its own", () => {
  const SAID = "Give the Client Secret for agents too.";
  const first = draw({
    ...FOR_AGENTS,
    agents: { how: FOR_AGENTS.agents.how, secretSet: false },
  });
  type(first.field("Client ID for agents"), "agents-client");
  assert.equal(first.save(), SAID);
  assert.deepEqual(first.saved, []);

  // The secret that is saved is the other client's.
  const another = draw(FOR_AGENTS);
  type(another.field("Client ID for agents"), "another-client");
  assert.equal(another.save(), SAID);
  assert.deepEqual(another.saved, []);
});

test("a client for agents goes only by its tick, whatever else was typed for it", () => {
  const REMOVE = "Remove this client";
  const tickOf = (container: HTMLElement) => {
    const label = [...container.querySelectorAll("label")].find(
      ({ textContent }) => textContent === REMOVE
    );
    return label?.querySelector("input");
  };
  const cleared = draw(FOR_AGENTS);
  assert.ok(
    cleared.container.textContent.includes(
      "It stays at Board, and its secret stays saved on this server."
    )
  );
  type(cleared.field("Client ID for agents"), "");
  assert.equal(
    cleared.save(),
    `Give the Client ID for agents, or tick ${REMOVE}.`
  );
  assert.deepEqual(cleared.saved, []);
  type(cleared.field("Client Secret for agents"), "a-secret");
  type(cleared.field("Name"), "Office");
  act(() => {
    tickOf(cleared.container)?.click();
  });
  assert.equal(cleared.save(), undefined);
  assert.deepEqual(
    cleared.saved.map(({ agents, clientId, name }) => ({
      agents,
      clientId,
      name,
    })),
    [{ agents: "remove", clientId: "work-client", name: "Office" }]
  );
  assert.equal(cleared.field("Client Secret for agents").value, "");
  assert.ok(!JSON.stringify(cleared.saved).includes("a-secret"));
  // The page hands the same word on to connect.
  const [given] = cleared.saved;
  const [suite] = suitesOf(sample.services, sample.accounts);
  assert.ok(given !== undefined && suite !== undefined);
  const sent = appForPage(
    suite,
    appInputFrom(suite, [FOR_AGENTS], given, FOR_AGENTS.ref)
  );
  assert.equal(sent.agents, "remove");
  assert.equal(sent.secret, undefined);

  // There is nothing to remove from an app that has none.
  const { container } = draw({
    ...FOR_AGENTS,
    agents: { how: FOR_AGENTS.agents.how, secretSet: false },
  });
  assert.equal(tickOf(container), undefined);
});

test("a Client ID typed for a new app goes when the console goes on a stream, and is asked for again", async () => {
  const { field, save, saved } = draw(undefined);
  type(field("Client ID"), "ada@exam");
  type(field("Client Secret"), "pasted-once");
  await broadcast();
  assert.equal(heldNow().includes("ada@exam"), false);
  assert.equal(field("Client ID").placeholder, "Type it again");
  save();
  assert.deepEqual(saved, []);
  assert.equal(field("Client Secret").value, "pasted-once");
});

test("a Client ID for agents that went with the switch is asked for again, not left out", async () => {
  const { container, field, save, saved } = draw({
    ...app,
    agents: { how: "Mark it for agents.", secretSet: false },
  });
  const folded = field("Client ID for agents").closest("details");
  assert.ok(folded);
  folded.open = true;
  type(field("Client ID for agents"), "ada@exam");
  await broadcast();
  assert.equal(heldNow().includes("ada@exam"), false);
  folded.open = false;
  assert.equal(save(), "Give the Client ID for agents too.");
  assert.equal(folded.open, true);
  assert.equal(container.querySelector("details")?.open, false);
  assert.deepEqual(saved, []);
});

test("a missing client ID opens For agents on Save unless removal is ticked", () => {
  const { field, container, save, saved } = draw(FOR_AGENTS);
  const part = field("Client ID for agents").closest("details");
  assert.ok(part);
  part.open = true;
  type(field("Client ID for agents"), "");
  part.open = false;
  assert.equal(
    save(),
    "Give the Client ID for agents, or tick Remove this client."
  );
  assert.equal(part.open, true);
  assert.equal(saved.length, 0);
  act(() => {
    container
      .querySelector<HTMLInputElement>('[name="remove-agents"]')
      ?.click();
  });
  part.open = false;
  assert.equal(save(), undefined);
  assert.equal(part.open, false);
  assert.equal(saved[0]?.agents, "remove");
});
