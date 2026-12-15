// A request that does not get through fails as ServiceUnavailable saying the service and the kind
// of failure, and how many addresses were tried: never the address it went to, which for a
// discovered target is the vendor's choice, nor the method, the path or the transport's text.
import assert from "node:assert/strict";

import { Exit } from "effect";
import { test } from "vitest";

import {
  LIST,
  LISTED_HOST,
  recordingTracer,
  sendToListed,
} from "./listed-world.ts";

test("a listed server that cannot be reached is named nowhere in the failure", async () => {
  const { tracer } = recordingTracer();
  const exit = await sendToListed(
    "/library/sections/secret-section",
    (url) =>
      url.hostname === "clients.plex.tv" ? Response.json(LIST) : "unreachable",
    tracer
  );
  assert.ok(Exit.isFailure(exit), String(exit));
  const [reason] = exit.cause.reasons;
  assert.ok(reason?._tag === "Fail", String(exit.cause));
  const failure = reason.error;
  assert.equal(failure._tag, "ServiceUnavailable");
  assert.ok("reason" in failure, String(exit.cause));
  assert.equal(
    failure.reason,
    "Plex: the target: none of its 1 addresses answered: Plex did not answer: it could not be reached"
  );
  for (const said of [failure.reason, failure.message, String(exit.cause)]) {
    for (const vendor of [
      LISTED_HOST,
      "plex.direct",
      "32400",
      "secret-section",
      "GET",
      "fetch failed",
    ]) {
      assert.equal(said.includes(vendor), false, `${vendor} in ${said}`);
    }
  }
});
