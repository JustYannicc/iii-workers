import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer } from "effect";
import { call, serve, testLayer } from "iii-effect";

import { uiContent, uiContentLive, UiAssetMissing } from "../src/console-ui.ts";
import {
  AccountNotFound,
  accountsList,
  removeAccount,
  setEnabled,
  SignInRefused,
  signInCancel,
  signInFinish,
  signInStart,
  signInStatus,
  UnexpectedAnswer,
} from "../src/contracts.ts";
import { scrubReason } from "../src/scrub.ts";
import { accountList, claudeSpent } from "./fixtures.ts";
import { harness } from "./harness.ts";

const SPENT = claudeSpent.auth_index;
const CODE = "one-time-code-that-must-not-leak";
const REDIRECT = `http://localhost:54545/callback?code=${CODE}&state=st-1`;
const HOME_PATH = "/srv/cli-proxy-api/auths";

const noFileNameOrCode = (value: unknown) => {
  const text = JSON.stringify(value);
  assert.equal(text.includes(claudeSpent.name), false, text);
  assert.equal(text.includes(CODE), false, text);
  assert.equal(text.includes(HOME_PATH), false, text);
};

await test("turning an account off sends its file name and index to the proxy, and names it by label everywhere else", async () => {
  const { eventsOf, run, seen } = harness({
    "auth-files": { body: accountList },
    "auth-files/status": { body: { status: "ok" } },
  });
  const result = await run(call(setEnabled, { enabled: false, index: SPENT }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { enabled: false, index: SPENT });
  const write = seen.find(({ method }) => method === "PATCH");
  assert.equal(write?.url.pathname, "/v0/management/auth-files/status");
  assert.deepEqual(write?.body, {
    auth_index: SPENT,
    disabled: true,
    name: claudeSpent.name,
  });
  const [event] = await eventsOf("gateway::accounts::set-enabled");
  assert.partialDeepStrictEqual(event, {
    gateway: { account: "claude-aaaaaa", enabled: false },
  });
  noFileNameOrCode(event);
});

await test("a refused write names the account by label and hides the host's paths, in the failure and the event", async () => {
  const { eventsOf, run } = harness({
    "auth-files": { body: accountList },
    "auth-files/status": {
      body: {
        error: `failed to update ${HOME_PATH}/${claudeSpent.name}: permission denied; ${claudeSpent.name} is locked by /var/lib/proxy/lock`,
      },
      status: 500,
    },
  });
  const result = await run(call(setEnabled, { enabled: false, index: SPENT }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof UnexpectedAnswer
  );
  assert.equal(
    result.failure.reason,
    "failed to update claude-aaaaaa: permission denied; claude-aaaaaa is locked by [path]"
  );
  const [event] = await eventsOf("gateway::accounts::set-enabled");
  noFileNameOrCode(event);
  assert.ok(JSON.stringify(event).includes("claude-aaaaaa"));
});

await test("scrubbing keeps the words and replaces paths, the file name and one-time codes", () => {
  const account = { file: "claude-spent.json", label: "claude-aaaaaa" };
  assert.equal(
    scrubReason(
      String.raw`open C:\proxy\auths\claude-spent.json: denied`,
      account
    ),
    "open claude-aaaaaa: denied"
  );
  assert.equal(
    scrubReason("failed to remove file: /tmp/x/other.json: busy", account),
    "failed to remove file: [path]: busy"
  );
  assert.equal(
    scrubReason(`bad redirect ${REDIRECT}`),
    "bad redirect http://localhost:54545/callback?code=[code]&state=st-1"
  );
  assert.equal(
    scrubReason(
      // check-public: allow-next-line an invented home folder with a space, the shape the scrub must remove
      "open /Users/Jane Doe/.cli-proxy-api/claude-spent.json: denied",
      account
    ),
    "open claude-aaaaaa: denied"
  );
  assert.equal(
    // check-public: allow-next-line an invented home folder with a space, the shape the scrub must remove
    scrubReason("cannot write /Users/Jane Doe/.cli-proxy-api/other file.json"),
    "cannot write [path]"
  );
  assert.equal(
    scrubReason("read and/or write refused"),
    "read and/or write refused"
  );
});

await test("removing an account deletes it by name, never all of them", async () => {
  const { run, seen } = harness({
    "auth-files": { body: accountList },
  });
  // The delete answers on the same path as the list: the fake proxy answers by path.
  const result = await run(call(removeAccount, { index: SPENT }));
  assert.ok(result._tag === "Success");
  const remove = seen.find(({ method }) => method === "DELETE");
  assert.equal(remove?.url.pathname, "/v0/management/auth-files");
  assert.equal(remove?.url.searchParams.get("name"), claudeSpent.name);
  assert.equal(remove?.url.searchParams.has("all"), false);
});

await test("an account the proxy does not list fails before anything is written", async () => {
  const { run, seen } = harness({ "auth-files": { body: accountList } });
  const result = await run(
    call(setEnabled, { enabled: true, index: "ffffff0000000000" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof AccountNotFound
  );
  assert.ok(seen.every(({ method }) => method === "GET"));
});

await test("an account listed without a file name is not found, and no DELETE is sent", async () => {
  const { run, seen } = harness({
    "auth-files": {
      body: { ...accountList, files: [{ ...claudeSpent, name: "" }] },
    },
  });
  const result = await run(call(removeAccount, { index: SPENT }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof AccountNotFound
  );
  assert.equal(
    seen.some(({ method }) => method === "DELETE"),
    false
  );
});

await test("a sign-in starts at the vendor's address with is_webui, and finishes with the browser's address", async () => {
  const { eventsOf, run, seen } = harness({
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
  const callback = seen.find(({ method }) => method === "POST");
  assert.deepEqual(callback?.body, {
    provider: "anthropic",
    redirect_url: REDIRECT,
    state: "st-1",
  });
  for (const event of await eventsOf("gateway::sign-in::finish")) {
    noFileNameOrCode(event);
  }
});

await test("a device-flow sign-in returns its code and says it is a device flow", async () => {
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

await test("a callback the proxy refuses is SignInRefused with its reason, and its event keeps no code", async () => {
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
  noFileNameOrCode(event);
});

await test("a status check reads get-auth-status with the state, and cancel deletes the session", async () => {
  const { run, seen } = harness({
    "get-auth-status": { body: { status: "wait" } },
    "oauth-session": { body: { cancelled: true, status: "ok" } },
  });
  const status = await run(call(signInStatus, { state: "st-3" }));
  assert.ok(status._tag === "Success");
  assert.deepEqual(status.success, { status: "wait" });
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

await test("an empty or blank state is refused before the proxy is asked", async () => {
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

await test("a completed sign-in the proxy could not verify or adopt is an error with the reason", async () => {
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

await test("the console asset function serves only its two assets", async () => {
  const layer = serve(uiContentLive).pipe(Layer.provideMerge(testLayer({})));
  const result = await Effect.runPromise(
    Effect.result(call(uiContent, { path: "gateway/other.js" })).pipe(
      Effect.provide(layer)
    )
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof UiAssetMissing
  );
  assert.equal(result.failure.path, "gateway/other.js");
});

await test("an account's last error leaves the worker without the host's paths or its file name", async () => {
  const { run } = harness({
    "auth-files": {
      body: {
        ...accountList,
        files: [
          {
            ...claudeSpent,
            status_message: JSON.stringify({
              error: {
                // check-public: allow-next-line an invented home folder with a space, the shape the scrub must remove
                message: `open /Users/Jane Doe/.cli-proxy-api/${claudeSpent.name}: permission denied for someone@example.com`,
                type: "io_error",
              },
            }),
          },
        ],
      },
    },
  });
  const result = await run(call(accountsList, {}));
  assert.ok(result._tag === "Success");
  assert.equal(
    result.success.accounts[0]?.lastError,
    "io_error: open claude-aaaaaa: permission denied for [email]"
  );
});

await test("a finish the proxy calls already completed reads the status, and ok is ok", async () => {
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

await test("a sign-in the proxy did not save is an error, not ok", async () => {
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
