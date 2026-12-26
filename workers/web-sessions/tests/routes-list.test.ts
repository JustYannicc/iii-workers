import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { listRoutes, register } from "../src/contracts.ts";
import { harness, SHOP } from "./harness.ts";
import { describeStandIn } from "./stand-in/site.ts";

const HOME = { egress: "home", runs_on: "engine" } as const;

/** What `caller` is told, with the stand-in site registered and these routes set. */
const listed = async (
  caller: string,
  routes: Record<
    string,
    { egress?: string; on_down?: "direct"; runs_on: "engine" }
  >,
  owners: Readonly<Record<string, string>> = {}
) => {
  const owner = harness();
  const created = await owner.run(
    call(register, {
      ...describeStandIn("https://shop.example.org:8443"),
      contract: 3,
    })
  );
  assert.ok(created._tag === "Success", JSON.stringify(created));
  return await Effect.runPromise(
    Effect.result(call(listRoutes, {})).pipe(
      Effect.provide(
        harness({ caller, owners, settings: { routes }, vault: owner.vault })
          .worker
      )
    )
  );
};

test("a site without a route is listed as leaving from the engine", async () => {
  const found = await listed("apps", {});
  assert.ok(found._tag === "Success", JSON.stringify(found));
  assert.deepEqual(found.success, {
    sites: [{ accounts: [], id: "stand-in", owner: SHOP }],
  });
});

test("a site's route, an account's own and one for a site nobody registered are all listed", async () => {
  const found = await listed("apps", {
    "gone/work": HOME,
    "stand-in": HOME,
    "stand-in/a/b": { on_down: "direct", runs_on: "engine" },
  });
  assert.ok(found._tag === "Success", JSON.stringify(found));
  const route = { ...HOME, on_down: "fail" };
  assert.deepEqual(found.success, {
    sites: [
      { accounts: [{ account: "work", route }], id: "gone" },
      {
        accounts: [
          { account: "a/b", route: { on_down: "direct", runs_on: "engine" } },
        ],
        id: "stand-in",
        owner: SHOP,
        route,
      },
    ],
  });
});

test("a site pinned to another worker is that worker's", async () => {
  const found = await listed("apps", {}, { "stand-in": "other-shop" });
  assert.ok(found._tag === "Success", JSON.stringify(found));
  assert.equal(found.success.sites[0]?.owner, "other-shop");
});

test("only apps is told", async () => {
  const refused = await listed("browser-hints", { "stand-in": HOME });
  assert.ok(refused._tag === "Failure");
  assert.equal(refused.failure._tag, "NotAllowed");
});
