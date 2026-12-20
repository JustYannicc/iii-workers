import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { call, implement, serve } from "iii-effect";
import {
  egressStatus,
  egressVerify,
} from "iii-effect-adapters/egress-contracts";
import { test } from "vitest";
import { canSignIn } from "web-sessions/contracts";
import { withWebSessions } from "web-sessions/testing";

import { getProfileLive } from "../src/account.ts";
import { getLesson, getProfile, SessionRefused } from "../src/contracts.ts";
import { paceLayer } from "../src/pace.ts";
import { web } from "../src/service.ts";
import { publicLayer, sessionLive } from "../src/session.ts";
import { asvzKit } from "../src/site.ts";
import { getLessonLive } from "../src/timetable.ts";

const reads = serve(getProfileLive, getLessonLive).pipe(
  Layer.provide(Layer.mergeAll(sessionLive, publicLayer, paceLayer(1)))
);

test("member calls accept Connect account names", () => {
  const accepts = Schema.is(getProfile.input);
  assert.ok(accepts({ account: "second-member" }));
  assert.ok(!accepts({ account: "second_member" }));
});

test("each named account reads its own profile and an ambiguous read stays local", async ({
  onTestFinished,
}) => {
  const sessions = await withWebSessions(
    asvzKit,
    { "/tn-api/api/MemberPerson": ({ account }) => ({ json: { account } }) },
    { accounts: ["first", "second"], functions: reads }
  );
  onTestFinished(sessions.close);
  const ambiguous = await sessions.run(call(getProfile, {}));
  assert.ok(
    ambiguous._tag === "Failure" && ambiguous.failure instanceof SessionRefused
  );
  assert.match(ambiguous.failure.reason, /name the account/u);
  assert.deepEqual(sessions.seen, []);
  const profile = async (account: string) => {
    const result = await sessions.run(call(getProfile, { account }));
    assert.ok(result._tag === "Success");
    return result.success.profile;
  };
  assert.deepEqual(await profile("second"), { account: "second" });
  assert.deepEqual(await profile("first"), { account: "first" });
  assert.deepEqual(await profile("second"), { account: "second" });
  assert.deepEqual(
    sessions.seen.map(({ method, account }) => [method, account]),
    [
      ["GET", "second"],
      ["GET", "first"],
      ["GET", "second"],
    ]
  );
});

test("Connect can recheck the site after a route outage that blocked guest and member reads", async ({
  onTestFinished,
}) => {
  let up = false;
  let verified = false;
  const route = serve(
    implement(egressStatus, () =>
      Effect.succeed({
        daemon: up,
        listening: { http: true, socks: true },
        proxy: "socks5://127.0.0.1:1080",
        reason: "private diagnostic",
        up,
      })
    ),
    implement(egressVerify, () =>
      Effect.succeed({ expected_by: "tailnet" as const, ok: verified })
    )
  );
  const sessions = await withWebSessions(
    asvzKit,
    {},
    {
      functions: Layer.mergeAll(reads, route),
      settings: {
        routes: {
          asvz: { egress: "example", on_down: "fail", runs_on: "engine" },
        },
      },
    }
  );
  onTestFinished(sessions.close);
  const { auth } = web.service;
  assert.ok(auth.type === "web_session");
  const ready = async () =>
    await sessions.run(call(canSignIn, { site: auth.site }), {
      worker: "connect",
    });
  const before = await ready();
  assert.ok(before._tag === "Success");
  assert.equal(before.success.ready, false);
  assert.equal(before.success.route_state, "down");
  assert.equal(before.success.route, "example");
  const guest = await sessions.run(call(getLesson, { lesson_id: 800_001 }));
  const member = await sessions.run(call(getProfile, { account: "personal" }));
  for (const result of [guest, member]) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof SessionRefused
    );
    assert.match(result.failure.reason, /example/u);
    assert.match(result.failure.reason, /Tailscale/u);
    assert.doesNotMatch(result.failure.reason, /private diagnostic/u);
  }
  assert.deepEqual(sessions.seen, []);
  up = true;
  const unverified = await ready();
  assert.ok(unverified._tag === "Success");
  assert.equal(unverified.success.ready, false);
  verified = true;
  const after = await ready();
  assert.ok(after._tag === "Success");
  assert.deepEqual(after.success, { ready: true });
});
