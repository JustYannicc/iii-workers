// @vitest-environment happy-dom
// The one form of an OAuth app: where it is made and what to allow there for a new one, and only
// what can change for one that is there.
import assert from "node:assert/strict";

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test } from "vitest";

import { AppForm } from "../../ui/src/one-flow/app-form.tsx";
import type { App, AppGiven, Service } from "../../ui/src/one-flow/service.ts";
import { type } from "./flow-dom.ts";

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
