// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { ConsolePage } from "iii-effect-ui/react";
import { fakeConsole } from "iii-effect-ui/testing";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test } from "vitest";

import { connectionsListPhrases } from "../../src/phrases/connections-list.ts";
import { AppRow } from "../../ui/src/one-flow/app-row.tsx";
import { appAccountsFrom } from "../../ui/src/one-flow/from-app.ts";
import type { Installation } from "../../ui/src/page-lists.ts";
import { answers, vault } from "../service-answers.ts";
import { dialog, dialogText } from "./one-dialog.ts";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const draw = (app: Installation) => {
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
      createElement(ConsolePage, {
        children: createElement(AppRow, { app }),
        host: fakeConsole(answers([app])),
      })
    );
  });
  return container;
};

/** What the dialog says of how it is connected, opened by the first button of its row that can. */
const connecting = (app: Installation) => {
  const page = draw(app);
  const button = [...page.querySelectorAll("button")].find(
    (each) =>
      !each.disabled &&
      /^(?:Add account|Sign in)/u.test(each.getAttribute("aria-label") ?? "")
  );
  assert.ok(button, page.textContent);
  act(() => {
    button.click();
  });
  const links = [...dialog().querySelectorAll("a")].map((each) =>
    each.getAttribute("href")
  );
  const said = dialogText();
  assert.equal(dialog().querySelectorAll("input").length, 0);
  act(() => {
    [...dialog().querySelectorAll("button")]
      .find(({ textContent }) => textContent === "Cancel")
      ?.click();
  });
  return { links, page, said };
};

test("the app's check and settings destination take precedence over requirements", () => {
  const page = draw({
    ...vault,
    status: { state: "working", said: "Your vault is available." },
    settings: { configuration_id: "my/vault", field: "vault name" },
  });
  assert.match(page.textContent, /Connected/u);
  assert.match(page.textContent, /Your vault is available/u);
  assert.doesNotMatch(page.textContent, /Not checked|ACCESS/u);
  for (const [state, says, does] of [
    [
      "needs_attention",
      /Needs sign-in/u,
      "Sign in again: Account at 1Password",
    ],
    ["cant_check", /Error/u, "Check now: Account at 1Password"],
  ] as const) {
    const problem = draw({
      ...vault,
      status: { state, said: "The vault is unavailable." },
    });
    assert.match(problem.textContent, /The vault is unavailable/u);
    assert.doesNotMatch(problem.textContent, /Connected/u);
    assert.match(problem.textContent, says);
    assert.ok(problem.querySelector(`[aria-label="${does}"]`));
    assert.ok(
      problem.querySelector('[aria-label="More for Account at 1Password"]')
    );
  }
});

test("installed apps show what they need without naming the setting or machine variable", () => {
  const { links, page, said } = connecting({
    worker: "gateway",
    needs: [
      { key: { setting: "managementKey" } },
      { key: { env: "HISTORY_KEY", why: "On the machine" } },
    ],
  });
  assert.doesNotMatch(
    page.textContent,
    /Connected|Error|Checking|Needs sign-in/u
  );
  assert.match(page.textContent, /Its key is in Gateway's settings/u);
  assert.doesNotMatch(page.textContent, /on the server|Needs a key/u);
  assert.match(said, /Gateway's key goes into its settings\./u);
  assert.deepEqual(links, ["#/configuration/workers/gateway"]);
  assert.doesNotMatch(page.textContent, /managementKey|HISTORY_KEY/u);
  // Nothing else on this row says that a key on the server may be what is missing.
  assert.match(
    draw({
      worker: "messages-bridges",
      needs: [
        "account",
        "sign_in_by_hand",
        { key: { env: "BRIDGES_KEY", why: "On the machine" } },
      ],
    }).textContent,
    /Sign in by hand.*Its key is on the server/u
  );
  assert.match(
    draw({ worker: "migros", needs: ["sign_in_by_hand"] }).textContent,
    /Sign in by hand/u
  );
  assert.match(
    draw({ worker: "withings", needs: ["account"] }).textContent,
    /Withings is installed/u
  );
});

test("the vault opens the field in the configuration the app named", () => {
  const { links, page, said } = connecting(vault);
  assert.match(page.textContent, /Needs sign-in/u);
  assert.match(page.textContent, /Set up 1Password access on the server/u);
  assert.match(said, /Set 1Password up in its settings\./u);
  assert.deepEqual(links, ["#/configuration/workers/sample-backend/vault"]);
});

test("TypeSafe opens only a uniquely identified settings form without asking for a key", () => {
  const app = {
    worker: "judge-typesafe",
    name: "TypeSafe (Jev)",
    needs: [{ key: { setting: "api_key" } }],
    status: {
      state: "needs_attention",
      said: "Set the API key in TypeSafe's settings.",
    },
  } as const;
  const { links, page } = connecting({
    ...app,
    settings: { configuration_id: "demo-judge-typesafe", field: "api_key" },
  });
  assert.equal(page.querySelector("h3")?.textContent, app.name);
  assert.match(page.textContent, /Needs sign-in/u);
  assert.ok(page.textContent.includes(app.status.said));
  assert.deepEqual(links, [
    "#/configuration/workers/demo-judge-typesafe/api_key",
  ]);
  assert.deepEqual(connecting(app).links, []);
});

test("a worker that says whether its own key works shows that in place of the note", () => {
  const app = {
    worker: "gateway",
    needs: [
      { key: { setting: "managementKey" } },
      { key: { env: "HISTORY_KEY", why: "On the machine" } },
    ],
    settings: { configuration_id: "gateway", field: "instances" },
  } as const;
  const works = draw({
    ...app,
    status: {
      said: connectionsListPhrases["connections-list.key.working"],
      state: "working",
    },
  });
  assert.match(works.textContent, /Connected/u);
  assert.match(works.textContent, /Its key works\./u);
  assert.doesNotMatch(works.textContent, /can't see whether/u);
  for (const said of [
    connectionsListPhrases["connections-list.key.not_set"],
    connectionsListPhrases["connections-list.key.refused"],
  ]) {
    const {
      links,
      page,
      said: inDialog,
    } = connecting({ ...app, status: { said, state: "needs_attention" } });
    // Its settings only name where the key is kept, so nobody is sent there for it.
    assert.match(inDialog, /Gateway's key is kept on the server\./u);
    assert.doesNotMatch(inDialog, /goes into its settings/u);
    assert.match(page.textContent, /Needs sign-in/u);
    assert.ok(page.textContent.includes(said));
    assert.doesNotMatch(page.textContent, /can't see whether/u);
    assert.deepEqual(links, ["#/configuration/workers/gateway/instances"]);
  }
  const said = connectionsListPhrases["connections-list.key.cant_check"];
  const unknown = draw({ ...app, status: { said, state: "cant_check" } });
  assert.match(unknown.textContent, /Error/u);
  assert.ok(unknown.textContent.includes(said));
  assert.doesNotMatch(unknown.textContent, /can't see whether|refused/u);
});

test.each<[string, Installation, string]>([
  ["1Password", vault, "This is up to 1Password's settings."],
  [
    "Gateway",
    {
      needs: [{ key: { setting: "managementKey" } }],
      settings: { configuration_id: "gateway", field: "instances" },
      worker: "gateway",
    },
    "Gateway is set up on the server.",
  ],
])("the menu of %s says who can change what it can't", (name, app, why) => {
  const [account] = appAccountsFrom(
    { ...app, status: { said: "It works.", state: "working" } },
    name,
    false
  );
  assert.equal(account?.whyNot?.remove, why);
});
