// What keeps a person's choices safe, and how a refused role and a production name are judged.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import { SCOPE } from "../src/choices.ts";
import {
  checkAccess,
  listAccounts,
  ServiceUnavailable,
  setProduction,
} from "../src/contracts.ts";
import { namedProduction } from "../src/settings.ts";
import { rpc, standIn, WORK_ID } from "./stand-in.ts";

test("production words count as words of their own, camelCase included", () => {
  const words = ["prod", "production"];
  for (const name of [
    "shop-prod",
    "ShopProd",
    "PRODAccount",
    "prod_eu",
    "Production",
  ]) {
    assert.equal(namedProduction(name, words), true, name);
  }
  for (const name of ["acmeprod", "products", "Sandbox"]) {
    assert.equal(namedProduction(name, words), false, name);
  }
});

test("a refused role is the access check's answer, not its failure", async () => {
  const { run } = standIn({ listRefused: true });
  const result = await run(
    call(checkAccess, { aws_account: "Sandbox", role: "Admin" })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.works, false);
  assert.match(result.success.text.join(" "), /AccessDenied/u);
});

test.each([
  ["under the sign-in's id", `account/${WORK_ID}`],
  ["under its name, from an earlier version", "choices/work"],
])(
  "saved choices that do not read are refused, never overwritten: %s",
  async (_where, key) => {
    const { run, state } = standIn();
    state("state::set", {
      key,
      scope: SCOPE,
      value: "{not json",
    });
    const marked = await run(
      call(setProduction, { aws_account_id: "123456789012", production: true })
    );
    assert.ok(
      marked._tag === "Failure" && marked.failure instanceof ServiceUnavailable
    );
    const listed = await run(call(listAccounts, {}));
    assert.ok(
      listed._tag === "Failure" && listed.failure instanceof ServiceUnavailable
    );
    assert.deepEqual(state("state::get", { key, scope: SCOPE }), {
      value: "{not json",
    });
  }
);

test("an access check lists the role's tools over a signed session and runs none", async () => {
  const { run, sent } = standIn();
  const result = await run(
    call(checkAccess, { aws_account: "Sandbox", role: "Admin" })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.works, true);
  const methods = sent
    .filter((each) => each.sign !== undefined)
    .map((each) => rpc(each).method);
  assert.deepEqual(methods, [
    "initialize",
    "notifications/initialized",
    "tools/list",
  ]);
});
