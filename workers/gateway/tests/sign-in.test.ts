import assert from "node:assert/strict";

import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { call, waitFor } from "iii-effect";
import { test } from "vitest";

import {
  SignInRefused,
  signInCancel,
  signInFinish,
  signInStart,
  signInStatus,
} from "../src/contracts.ts";
import { REDIRECT, noFileNameOrCode } from "./account-action-fixtures.ts";
import { FIXTURE_NOW } from "./fixtures.ts";
import { harness } from "./harness.ts";

test("a sign-in starts at the vendor's address with is_webui, and finishes with the browser's address", async () => {
  const { changes, eventsOf, run, seen } = harness({
    "anthropic-auth-url": {
      body: {
        state: "st-1",
        status: "ok",
        url: "https://vendor.example.com/oauth?x=1",
      },
    },
    "get-auth-status": { body: { adopted: true, status: "ok" } },
    "oauth-callback": { body: { status: "ok" } },
  });
  const started = await run(call(signInStart, { provider: "claude" }));
  assert.ok(started._tag === "Success");
  assert.deepEqual(started.success, {
    flow: "redirect",
    provider: "claude",
    state: "st-1",
    url: "https://vendor.example.com/oauth?x=1",
  });
  assert.equal(seen[0]?.url.searchParams.get("is_webui"), "true");

  const finished = await run(
    call(signInFinish, {
      provider: "claude",
      redirectUrl: REDIRECT,
      state: "st-1",
    })
  );
  assert.ok(finished._tag === "Success");
  assert.deepEqual(finished.success, { status: "ok" });
  assert.equal(changes.size, 1);
  const callback = seen.find(({ method }) => method === "POST");
  assert.deepEqual(callback?.body, {
    provider: "anthropic",
    redirect_url: REDIRECT,
    state: "st-1",
  });
  for (const event of await eventsOf("gateway::sign-in::finish")) {
    noFileNameOrCode(JSON.stringify(event));
  }
});

test("a device-flow sign-in returns its code and says it is a device flow", async () => {
  const { run } = harness({
    "xai-auth-url": {
      body: {
        expires_in: 600,
        flow: "device",
        state: "st-dev",
        status: "ok",
        url: "https://vendor.example.com/device",
        user_code: "ABCD-1234",
      },
    },
  });
  const started = await run(call(signInStart, { provider: "xai" }));
  assert.ok(started._tag === "Success");
  assert.deepEqual(started.success, {
    flow: "device",
    provider: "xai",
    state: "st-dev",
    url: "https://vendor.example.com/device",
    userCode: "ABCD-1234",
  });
});

test("a callback the proxy refuses is SignInRefused with its reason, and its event keeps no code", async () => {
  const { eventsOf, run } = harness({
    "oauth-callback": {
      body: { error: `invalid redirect_url ${REDIRECT}`, status: "error" },
      status: 400,
    },
  });
  const result = await run(
    call(signInFinish, {
      provider: "codex",
      redirectUrl: REDIRECT,
      state: "st-2",
    })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof SignInRefused
  );
  assert.equal(
    result.failure.reason,
    "invalid redirect_url http://localhost:54545/callback?code=[code]&state=st-1"
  );
  const [event] = await eventsOf("gateway::sign-in::finish");
  noFileNameOrCode(JSON.stringify(event));
});

test("a status check reads get-auth-status with the state, and cancel deletes the session", async () => {
  const { changes, run, seen } = harness({
    "get-auth-status": { body: { status: "wait" } },
    "oauth-session": { body: { cancelled: true, status: "ok" } },
  });
  const status = await run(call(signInStatus, { state: "st-3" }));
  assert.ok(status._tag === "Success");
  assert.deepEqual(status.success, { status: "wait" });
  assert.equal(changes.size, 0);
  const cancelled = await run(call(signInCancel, { state: "st-3" }));
  assert.ok(cancelled._tag === "Success");
  const [read, remove] = seen;
  assert.equal(read?.method, "GET");
  assert.equal(read?.url.pathname, "/v0/management/get-auth-status");
  assert.equal(read?.url.searchParams.get("state"), "st-3");
  assert.equal(remove?.method, "DELETE");
  assert.equal(remove?.url.pathname, "/v0/management/oauth-session");
  assert.equal(remove?.url.searchParams.get("state"), "st-3");
});

test("an empty or blank state is refused before the proxy is asked", async () => {
  const { run, seen } = harness({
    "get-auth-status": { body: { status: "ok" } },
  });
  const results = await Promise.all(
    ["", "  "].flatMap((state) => [
      run(call(signInStatus, { state })),
      run(call(signInCancel, { state })),
      run(
        call(signInFinish, { provider: "claude", redirectUrl: REDIRECT, state })
      ),
    ])
  );
  for (const result of results) {
    assert.notEqual(result._tag, "Success");
  }
  assert.deepEqual(seen, []);
});

test("a completed sign-in the proxy could not verify or adopt is an error with the reason", async () => {
  const cases = [
    [
      {
        adopted: false,
        status: "ok",
        verification_error: "token rejected for someone@example.com",
      },
      "token rejected for [email]",
    ],
    [
      {
        adopted: false,
        adoption_error: "Credential was replaced in active runtime after login",
        status: "ok",
      },
      "Credential was replaced in active runtime after login",
    ],
    [
      { adopted: false, status: "ok" },
      "the proxy saved the account but did not take it into use",
    ],
    [
      { error: "exchange failed for someone@example.com", status: "error" },
      "exchange failed for [email]",
    ],
  ] as const;
  const results = await Promise.all(
    cases.map(async ([body]) => {
      const { run } = harness({ "get-auth-status": { body } });
      return await run(call(signInStatus, { state: "st-4" }));
    })
  );
  for (const [at, result] of results.entries()) {
    assert.ok(result._tag === "Success");
    assert.deepEqual(result.success, {
      error: cases[at]?.[1],
      status: "error",
    });
  }
});

test("a finish the proxy calls already completed reads the status, and ok is ok", async () => {
  const conflict = {
    body: { error: "oauth flow is already completed", status: "error" },
    status: 409,
  };
  const done = harness({
    "get-auth-status": { body: { adopted: true, saved: true, status: "ok" } },
    "oauth-callback": conflict,
  });
  const finished = await done.run(
    call(signInFinish, {
      provider: "claude",
      redirectUrl: REDIRECT,
      state: "st-5",
    })
  );
  assert.ok(finished._tag === "Success");
  assert.deepEqual(finished.success, { status: "ok" });
  assert.ok(
    done.seen.some(({ url }) => url.pathname.endsWith("get-auth-status"))
  );

  const expired = harness({
    "get-auth-status": {
      body: { error: "unknown or expired state", status: "error" },
    },
    "oauth-callback": conflict,
  });
  const refused = await expired.run(
    call(signInFinish, {
      provider: "claude",
      redirectUrl: REDIRECT,
      state: "st-6",
    })
  );
  assert.ok(
    refused._tag === "Failure" && refused.failure instanceof SignInRefused
  );
  assert.equal(refused.failure.reason, "unknown or expired state");
});

test("a sign-in the proxy did not save is an error, not ok", async () => {
  const { run } = harness({
    "get-auth-status": { body: { auth_id: "a-1", saved: false, status: "ok" } },
  });
  const result = await run(call(signInStatus, { state: "st-7" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    error: "the proxy could not save the account",
    status: "error",
  });
});

test("status never nudges balance and a completed device sign-in started by the write does", async () => {
  const nudges: string[] = [];
  const stub = harness(
    {
      "xai-auth-url": {
        body: {
          flow: "device",
          state: "st-device",
          status: "ok",
          url: "https://vendor.example.com/device",
        },
      },
      "get-auth-status": { body: { adopted: true, status: "ok" } },
    },
    {
      balanceTriggers: {
        nudge: (name) =>
          Effect.sync(() => {
            nudges.push(name);
          }),
        request: () => Effect.void,
      },
    }
  );
  const result = await stub.run(
    Effect.gen(function* trackSignIn() {
      assert.equal(
        (yield* call(signInStatus, { state: "st-device" })).status,
        "ok"
      );
      assert.deepEqual(nudges, []);
      // The forecast waits for the next reading all the same.
      assert.deepEqual([...stub.changes], [["main", FIXTURE_NOW]]);
      yield* call(signInStart, { provider: "xai" });
      yield* TestClock.testClockWith((clock) =>
        waitFor("the sign-in completion check", () =>
          clock.stateUnsafe().sleeps.some(([at]) => at === FIXTURE_NOW + 2000)
        )
      );
      assert.deepEqual(nudges, []);
      yield* TestClock.adjust(2000);
      yield* waitFor("the balance nudge", () => nudges.length === 1);
    })
  );
  assert.equal(result._tag, "Success");
  assert.deepEqual(nudges, ["main"]);
  assert.equal(stub.changes.get("main"), FIXTURE_NOW + 2000);
});
