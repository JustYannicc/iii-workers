import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { register, siteHosts } from "../src/contracts.ts";
import { harness, SHOP } from "./harness.ts";
import { describeStandIn } from "./stand-in/site.ts";

test("only browser-hints gets the registered page hosts without accounts or API information", async () => {
  const owner = harness();
  const created = await owner.run(
    call(register, {
      ...describeStandIn("https://shop.example.org:8443"),
      contract: 3,
      origins: ["https://shop.example.org:8443", "https://id.example.org"],
      sign_in_at: { "https://shop.example.org:8443": "https://id.example.org" },
    })
  );
  assert.ok(created._tag === "Success", JSON.stringify(created));
  const read = async (caller: string) =>
    await Effect.runPromise(
      Effect.result(call(siteHosts, {})).pipe(
        Effect.provide(harness({ caller, vault: owner.vault }).worker)
      )
    );
  const refused = await read("other");
  assert.ok(refused._tag === "Failure");
  assert.equal(refused.failure._tag, "NotAllowed");
  const listed = await read("browser-hints");
  assert.ok(listed._tag === "Success", JSON.stringify(listed));
  assert.deepEqual(listed.success, {
    sites: [{ owner: SHOP, id: "stand-in", hosts: ["shop.example.org"] }],
  });
});
