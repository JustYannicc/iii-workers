// Asking Patreon for tiers: a question Patreon has timed out on for large accounts, so a slow or
// failed one is asked again without tiers, and a refusal of another kind is not. A question that
// takes too long is in watching.test.ts, on the layer's test clock.
import assert from "node:assert/strict";
import { test } from "node:test";

import { ServiceUnavailable } from "connect/contracts";
import { withConnect } from "connect/testing";
import { call } from "iii-effect";

import { listMemberships } from "../src/contracts.ts";
import { description, identity, served } from "./fixtures.ts";

await test("when Patreon times out on tiers, the memberships are asked for again without them", async () => {
  const { run, sent } = withConnect(
    served(),
    (request) =>
      request.query?.include?.includes("currently_entitled_tiers") === true
        ? { body: { errors: [{ title: "Gateway Timeout" }] }, status: 504 }
        : identity(false),
    { service: description }
  );
  const result = await run(call(listMemberships, {}));
  assert.equal(sent.length, 2);
  assert.equal(sent[1]?.query?.include, "memberships,memberships.campaign");
  assert.equal(sent[1]?.query?.["fields[tier]"], undefined);
  assert.ok(result._tag === "Success");
  assert.equal(result.success.memberships.length, 3);
  assert.ok(
    result.success.memberships.every((each) => each.tiers === undefined)
  );
});

await test("with the tiers setting off, Patreon is asked once and without tiers", async () => {
  const { run, sent } = withConnect(served({ tiers: false }), identity(false), {
    service: description,
  });
  const result = await run(call(listMemberships, {}));
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.query?.include, "memberships,memberships.campaign");
  assert.ok(result._tag === "Success");
});

await test("a refusal that is not a timeout is not asked again", async () => {
  const { run, sent } = withConnect(
    served(),
    { body: { errors: [{ detail: "Forbidden" }] }, status: 403 },
    {
      service: description,
    }
  );
  const result = await run(call(listMemberships, {}));
  assert.equal(sent.length, 1);
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "ServiceRefused");
});

await test("when connect gives up on the question with tiers, it is asked again without them", async () => {
  const { run, sent } = withConnect(
    served(),
    (request) =>
      request.query?.include?.includes("currently_entitled_tiers") === true
        ? new ServiceUnavailable({ reason: "timed out", service: "patreon" })
        : identity(false),
    { service: description }
  );
  const result = await run(call(listMemberships, {}));
  assert.equal(sent.length, 2);
  assert.ok(result._tag === "Success");
  assert.equal(result.success.memberships.length, 3);
});
