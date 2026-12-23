import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { signInState, startSignIn } from "../src/contracts.ts";
import { standIn } from "./stand-in.ts";

const page = { caller: "browser:example", worker: "aws" };
const start = {
  account: "work",
  region: "eu-west-1",
  start_url: "https://example.awsapps.com/start",
};
const follow = { attempt: "example-attempt" };

test("the sign-in goes to connect with its portal, region and name, then only its attempt is followed", async () => {
  const world = standIn({}, page);
  const result = await world.run(
    Effect.gen(function* signingIn() {
      const started = yield* call(startSignIn, start);
      const state = yield* call(signInState, { attempt: started.attempt });
      return { started, state };
    })
  );
  assert.ok(result._tag === "Success", String(result));
  assert.equal(result.success.started.code, "WXYZ-1234");
  assert.deepEqual(result.success.state, {
    account: "work",
    state: "connected",
  });
  assert.deepEqual(world.devices, [
    {
      account: "work",
      region: "eu-west-1",
      service: "aws",
      site: start.start_url,
    },
    { ...follow, service: "aws" },
  ]);
});

test("a missing device function or unknown AWS service needs a newer connect", async () => {
  const missing = standIn({}, { ...page, missingDevice: true });
  const unknown = standIn({ unknown: true }, page);
  for (const result of [
    await missing.run(call(startSignIn, start)),
    await missing.run(call(signInState, follow)),
    await unknown.run(call(startSignIn, start)),
  ]) {
    assert.ok(result._tag === "Failure");
    assert.equal(result.failure._tag, "ConnectNotReady");
  }
});

test("connect's reason reaches the page as ServiceUnavailable", async () => {
  const reason = "Say which region to use.";
  const world = standIn(
    { unavailableAt: "start", unavailableReason: reason },
    page
  );
  const result = await world.run(
    call(startSignIn, { start_url: start.start_url })
  );
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "ServiceUnavailable"
  );
  assert.equal(result.failure.reason, reason);
  assert.deepEqual(world.devices, [{ service: "aws", site: start.start_url }]);
});

test("another worker cannot start or follow the AWS page's sign-in", async () => {
  const world = standIn({}, { ...page, caller: "other" });
  for (const result of [
    await world.run(call(startSignIn, start)),
    await world.run(call(signInState, follow)),
  ]) {
    assert.ok(result._tag === "Failure");
    assert.equal(result.failure._tag, "CallFailed");
  }
  assert.deepEqual(world.devices, []);
});

test("the AWS page forwards explicit renewal intent to connect", async () => {
  const world = standIn({}, page);
  const result = await world.run(call(startSignIn, { ...start, again: true }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(world.devices, [
    {
      account: start.account,
      again: true,
      region: start.region,
      service: "aws",
      site: start.start_url,
    },
  ]);
});
