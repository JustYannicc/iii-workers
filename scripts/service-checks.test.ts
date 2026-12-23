// A service says what proves that an account of it works, or waits on a list that only shrinks.
import assert from "node:assert/strict";

import { test } from "vitest";

import type { Service } from "../workers/connect/src/contracts.ts";
import { serviceCheckProblems, unprovable } from "./service-checks.ts";

const keyed: Service = {
  api: { base_url: "https://api.keyed.example.com" },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  id: "keyed",
  name: "Keyed",
};
const checked: Service = {
  ...keyed,
  api: { ...keyed.api, check: { path: "/v1/me" } },
};
/** Signed in with an ID token alone, which asks the service nothing. */
const byToken: Service = {
  api: { base_url: "https://api.token.example.com" },
  auth: {
    client: { type: "operator" },
    issuer: "https://token.example.com",
    scopes: ["openid"],
    type: "oauth2",
  },
  id: "token",
  identity: { from: "id_token", id: "sub", issuer: "token.example.com" },
  name: "Token",
};

test("a key nobody can check and a sign-in known only by its ID token have nothing that proves them", () => {
  assert.deepEqual(unprovable([keyed, byToken]), ["keyed", "token"]);
  const [problem] = serviceCheckProblems([byToken], {});
  assert.match(problem ?? "", /Fix: api\.check in its description/u);
});

test("a who-am-I, a check of its own, or one of another service of its suite proves it", () => {
  const suite = { id: "maps", name: "Maps" };
  assert.deepEqual(
    unprovable([
      { ...keyed, identity: { id: "id", path: "/v1/me" } },
      checked,
      { ...keyed, id: "maps-routes", suite },
      { ...checked, id: "maps-places", suite },
    ]),
    []
  );
});

test("a site, a key its worker checks and one that cannot be connected yet are left to others", () => {
  assert.deepEqual(
    unprovable([
      { ...keyed, auth: { site: "keyed", type: "web_session" } },
      {
        ...keyed,
        auth: {
          checked_by: "worker",
          in: "header",
          name: "x-api-key",
          type: "api_key",
        },
      },
      { ...keyed, connecting: { not_yet: "Waits for its app." } },
    ]),
    []
  );
});

test("a listed service waits, and comes off the list once it has a check or is gone", () => {
  assert.deepEqual(serviceCheckProblems([keyed], { keyed: "why" }), []);
  for (const services of [[checked], []]) {
    const [problem] = serviceCheckProblems(services, { keyed: "why" });
    assert.match(problem ?? "", /take it off/u);
  }
});
