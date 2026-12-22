// A service says where a person gets everything its sign-in asks for, or that it cannot be
// connected yet; the services from before the rule wait on a list that only shrinks.
import assert from "node:assert/strict";

import { test } from "vitest";

import type {
  Service,
  ServiceInput,
} from "../workers/connect/src/contracts.ts";
import {
  connectionSourceProblems,
  missingSources,
} from "./connection-sources.ts";

const keyed: Service = {
  api: { base_url: "https://api.keyed.example.com" },
  auth: {
    fields: [
      { label: "Team", name: "team" },
      { default: "main", label: "Space", name: "space" },
    ],
    in: "header",
    name: "x-api-key",
    type: "api_key",
  },
  id: "keyed",
  name: "Keyed",
  site: { example: "keyed.example.com", kind: "host", name: "Address" },
};

const app: Service = {
  api: { base_url: "https://api.app.example.com" },
  auth: {
    client: { type: "operator" },
    issuer: "https://app.example.com",
    scopes: [],
    type: "oauth2",
  },
  id: "app",
  name: "App",
};

test("a key, its fields without a default, its address and an operator's app each need a source", () => {
  assert.deepEqual(missingSources(keyed), [
    "key_from",
    "fields_from.team",
    "site_from",
  ]);
  assert.deepEqual(missingSources(app), ["app_from"]);
  assert.deepEqual(
    missingSources({
      ...keyed,
      connecting: {
        fields_from: { team: { how: "Settings, then Team." } },
        key_from: { url: "https://keyed.example.com/keys" },
        site_from: { how: "The address you open it at." },
      },
    }),
    []
  );
});

test("a service that cannot be connected yet needs no source", () => {
  assert.deepEqual(
    missingSources({
      ...app,
      connecting: { not_yet: "It waits for the service to offer keys." },
    }),
    []
  );
});

test("a service without sources fails unless listed, and a listed one that says them, or is gone, comes off", () => {
  assert.match(
    connectionSourceProblems([app], []).join("\n"),
    /app asks for what its description does not say where to get \(app_from\)/u
  );
  assert.deepEqual(connectionSourceProblems([app], ["app"]), []);
  const told: Service = {
    ...app,
    connecting: { app_from: { url: "https://app.example.com/developers" } },
  };
  assert.match(
    connectionSourceProblems([told], ["app"]).join("\n"),
    /take it off/u
  );
  assert.match(
    connectionSourceProblems([], ["app"]).join("\n"),
    /no longer describes/u
  );
});

/** The app's service with one input, described as `input` says. */
const asking = (
  input: Pick<ServiceInput, "fills"> & Partial<ServiceInput>
): Service => ({
  ...app,
  api: {
    ...app.api,
    inputs: [{ kind: "text", label: "A password", name: "password", ...input }],
  },
  connecting: { app_from: { url: "https://app.example.com/developers" } },
});

test("an input that does not say what it is for, or what a request that carries it does, fails", () => {
  const fill = { path: "/users", pointers: ["/password"] };
  assert.match(
    connectionSourceProblems([asking({ fills: [fill] })], []).join("\n"),
    /password's purpose, password's doing on each of fills/u
  );
  const said = asking({
    fills: [{ ...fill, doing: "create a user" }],
    purpose: "Only for administrators.",
  });
  assert.deepEqual(connectionSourceProblems([said], []), []);
});
