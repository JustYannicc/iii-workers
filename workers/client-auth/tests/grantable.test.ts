import assert from "node:assert/strict";

import { test } from "vitest";

import { neverGrantable, parseGrantable } from "../src/grantable.ts";

test("the floor holds back the engine, settings, shells, credentials and the door", () => {
  for (const id of [
    "engine::functions::list",
    "compose::add",
    "configuration::set",
    "state::get",
    "shell::exec",
    "connect::request",
    "onepassword::items",
    "secrets::resolve",
    "secrets::access",
    "rbac-proxy::status",
    "client-auth::check",
    "mail::on-config-change",
    "mail::failure-detail",
  ]) {
    assert.ok(neverGrantable(id), id);
  }
  for (const id of ["secrets::lend::ask", "secrets::lend::end"]) {
    assert.ok(!neverGrantable(id), id);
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
    ["secrets::lend::ask"]
  );
});
