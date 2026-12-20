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
  assert.doesNotMatch(page.body.textContent, /Needs a key|ACCESS/u);
  assert.equal(
    page.querySelector("a")?.getAttribute("href"),
    "#/configuration/workers/my%2Fvault/vault%20name"
  );
  for (const state of ["needs_attention", "cant_check"] as const) {
    const problem = draw({
      ...vault,
      status: { state, said: "The vault is unavailable." },
    });
    assert.match(problem.body.textContent, /The vault is unavailable/u);
    assert.doesNotMatch(problem.body.textContent, /Connected/u);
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
  assert.match(page.body.textContent, /Needs a key/u);
  assert.match(page.body.textContent, /machine it runs on/u);
  assert.equal(
    page.querySelector("a")?.getAttribute("href"),
    "#/configuration/workers/gateway"
  );
  assert.doesNotMatch(page.body.textContent, /managementKey|HISTORY_KEY/u);
  assert.match(
    draw({ worker: "migros", needs: ["sign_in_by_hand"] }).body.textContent,
    /Sign in by hand/u
  );
  assert.match(
    draw({ worker: "withings", needs: ["account"] }).body.textContent,
    /Needs an account/u
  );
});

test("the vault opens the field in the configuration the app named", () => {
  const page = draw(vault);
  assert.match(page.body.textContent, /Needs attention/u);
  assert.match(page.body.textContent, /Set up 1Password access on the server/u);
  assert.equal(
    page.querySelector("a")?.getAttribute("href"),
    "#/configuration/workers/sample-backend/vault"
  );
});
