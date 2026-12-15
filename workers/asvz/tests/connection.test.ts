import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";
import { RouteUnavailable, signIn } from "web-sessions/contracts";
import { withWebSessions } from "web-sessions/testing";

import { web } from "../src/service.ts";
import { siteFor } from "../src/site.ts";

test("Connect explains why even a configured exit node cannot carry the sign-in", async ({
  onTestFinished,
}) => {
  const kit = siteFor("example");
  const site = kit.site.id;
  const account = "personal";
  const sessions = await withWebSessions(
    kit,
    {},
    {
      accounts: [],
      settings: {
        routes: {
          [`${site}/${account}`]: { egress: "example", runs_on: "engine" },
        },
      },
    }
  );
  onTestFinished(sessions.close);
  const result = await sessions.run(call(signIn, { account, site }), {
    caller: "connect",
  });
  assert.ok(
    result._tag === "Failure" && result.failure instanceof RouteUnavailable
  );
  assert.match(result.failure.reason, /proxy per tab/u);
  assert.deepEqual(sessions.seen, []);
  assert.equal(site, web.service.id);
  assert.match(web.service.connecting?.not_yet ?? "", /exit node.*browser/iu);
});
