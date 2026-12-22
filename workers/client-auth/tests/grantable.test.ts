import assert from "node:assert/strict";

import defaultDeny from "agent-guard/default-deny.json" with { type: "json" };
import { test } from "vitest";

import { neverGrantable, parseGrantable } from "../src/grantable.ts";

test("the floor holds back the engine, settings, shells, credentials and the door", () => {
  for (const id of [
    "engine::functions::list",
    "compose::add",
    "configuration::set",
    "state::get",
    "stream::get",
    "shell::exec",
    "connect::request",
    "onepassword::items",
    "secrets::resolve",
    "secrets::access",
    "rbac-proxy::status",
    "client-auth::check",
    "agent-guard::status",
    "approval-gate::status",
    "approval::resolve",
    "harness::send",
    "iii::durable::publish",
    "mail::on-config-change",
    "mail::failure-detail",
  ]) {
    assert.ok(neverGrantable(id), id);
  }
  for (const id of ["secrets::lend::ask", "secrets::lend::end"]) {
    assert.ok(!neverGrantable(id), id);
  }
});

test("whatever agents are denied by default is no client's, but for lending", () => {
  for (const { glob } of defaultDeny) {
    if (glob !== "secrets::*") {
      assert.ok(neverGrantable(glob.replaceAll("*", "x")), glob);
    }
  }
  for (const id of [
    "auth::get_token",
    "aws::script::run",
    "google-admin::verification-codes::list",
    "onepassword::secrets::get",
    "sandbox::exec",
    "web-sessions::run",
  ]) {
    assert.ok(neverGrantable(id), id);
  }
});

test("a grantable file naming a held-back function grants nothing", () => {
  assert.throws(() =>
    parseGrantable(JSON.stringify(["secrets::lend::ask", "secrets::resolve"]))
  );
  assert.throws(() => parseGrantable(JSON.stringify({ ids: [] })));
  assert.throws(() => parseGrantable("not json"));
  assert.deepEqual(
    [...parseGrantable(JSON.stringify(["secrets::lend::ask"]))],
    [["secrets::lend::ask", "none"]]
  );
});

test("a grantable file says which functions enforce limits, and says it once in known words", () => {
  const read = "forge-reads::gitlab::mr::list";
  const identity = { id: "forge-reads::gitlab::user::view", limits: "account" };
  assert.deepEqual(
    [
      ...parseGrantable(
        JSON.stringify([
          "secrets::lend::ask",
          { id: read, limits: "repository" },
          identity,
        ])
      ),
    ],
    [
      ["secrets::lend::ask", "none"],
      [read, "repository"],
      [identity.id, "account"],
    ]
  );
  for (const [why, entries] of Object.entries({
    "a kind of limit there is not": [{ id: read, limits: "none" }],
    "a misspelt field": [{ id: read, limit: "repository", limits: "account" }],
    "an entry that does not say": [{ id: read }],
    "one function, two entries": [read, { id: read, limits: "repository" }],
    "one held back": [{ id: "secrets::resolve", limits: "account" }],
  })) {
    assert.throws(() => parseGrantable(JSON.stringify(entries)), why);
  }
});
