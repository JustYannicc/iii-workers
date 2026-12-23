// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { test } from "vitest";

import { AppConnection } from "../../ui/src/app-connection.tsx";
import type { Installation } from "../../ui/src/page-lists.ts";
import { vault } from "../service-answers.ts";

const draw = (app: Installation) =>
  new DOMParser().parseFromString(
    renderToStaticMarkup(createElement(AppConnection, { app })),
    "text/html"
  );

test("the app's check and settings destination take precedence over requirements", () => {
  const page = draw({
    ...vault,
    status: { state: "working", said: "Your vault is available." },
    settings: { configuration_id: "my/vault", field: "vault name" },
  });
  assert.match(page.body.textContent, /Connected/u);
  assert.match(page.body.textContent, /Your vault is available/u);
  assert.doesNotMatch(page.body.textContent, /Not checked|ACCESS/u);
  assert.equal(
    page.querySelector('a[href^="#/configuration"]')?.getAttribute("href"),
    "#/configuration/workers/my%2Fvault/vault%20name"
  );
  for (const state of ["needs_attention", "cant_check"] as const) {
    const problem = draw({
      ...vault,
      status: { state, said: "The vault is unavailable." },
    });
    assert.match(problem.body.textContent, /The vault is unavailable/u);
    assert.doesNotMatch(problem.body.textContent, /Connected/u);
    assert.equal(
      problem.querySelector('a[target="_blank"]')?.textContent,
      state === "cant_check" ? "Manage access" : "Sign in to 1Password"
    );
  }
});

test("installed apps show what they need without naming the setting or machine variable", () => {
  const page = draw({
    worker: "gateway",
    needs: [
      { key: { setting: "managementKey" } },
      { key: { env: "HISTORY_KEY", why: "On the machine" } },
    ],
  });
  assert.match(page.body.textContent, /Not checked/u);
  assert.match(page.body.textContent, /Its key is in Gateway's settings/u);
  assert.doesNotMatch(page.body.textContent, /on the server|Needs a key/u);
  assert.equal(
    page.querySelector("a")?.getAttribute("href"),
    "#/configuration/workers/gateway"
  );
  assert.doesNotMatch(page.body.textContent, /managementKey|HISTORY_KEY/u);
  // Nothing else on this row says that a key on the server may be what is missing.
  assert.match(
    draw({
      worker: "messages-bridges",
      needs: [
        "account",
        "sign_in_by_hand",
        { key: { env: "BRIDGES_KEY", why: "On the machine" } },
      ],
    }).body.textContent,
    /Sign in by hand.*Its key is on the server/u
  );
  assert.match(
    draw({ worker: "migros", needs: ["sign_in_by_hand"] }).body.textContent,
    /Sign in by hand/u
  );
  assert.match(
    draw({ worker: "withings", needs: ["account"] }).body.textContent,
    /Sign-in unavailable.*Withings is installed/u
  );
});

test("the vault opens the field in the configuration the app named", () => {
  const page = draw(vault);
  assert.match(page.body.textContent, /Needs attention/u);
  assert.match(page.body.textContent, /Set up 1Password access on the server/u);
  assert.equal(
    page.querySelector('a[href^="#/configuration"]')?.getAttribute("href"),
    "#/configuration/workers/sample-backend/vault"
  );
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
  const page = draw({
    ...app,
    settings: { configuration_id: "demo-judge-typesafe", field: "api_key" },
  });
  assert.equal(page.querySelector("h3")?.textContent, app.name);
  assert.match(page.body.textContent, /Needs attention/u);
  assert.ok(page.body.textContent.includes(app.status.said));
  assert.equal(page.querySelectorAll("input, button").length, 0);
  assert.equal(
    page.querySelector("a")?.getAttribute("href"),
    "#/configuration/workers/demo-judge-typesafe/api_key"
  );
  assert.equal(draw(app).querySelectorAll("a").length, 0);
});
