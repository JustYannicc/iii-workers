import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import {
  call,
  consolePage,
  testLayer,
  uiContent,
  UiAssetMissing,
} from "iii-effect";
import { test } from "vitest";

import {
  AccountNotFound,
  accountsList,
  removeAccount,
  setEnabled,
  UnexpectedAnswer,
} from "../src/contracts.ts";
import { scrubReason } from "../src/scrub.ts";
import {
  HOME_PATH,
  REDIRECT,
  noFileNameOrCode,
} from "./account-action-fixtures.ts";
import { accountList, claudeSpent, FIXTURE_NOW } from "./fixtures.ts";
import { harness } from "./harness.ts";

const SPENT = claudeSpent.auth_index;
test("turning an account off sends its file name and index to the proxy, and names it by label everywhere else", async () => {
  const { changes, eventsOf, run, seen } = harness({
    "auth-files": { body: accountList },
    "auth-files/status": { body: { status: "ok" } },
  });
  const result = await run(call(setEnabled, { enabled: false, index: SPENT }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { enabled: false, index: SPENT });
  assert.deepEqual([...changes], [["main", FIXTURE_NOW]]);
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
  noFileNameOrCode(JSON.stringify(event));
});

test("a refused write names the account by label and hides the host's paths, in the failure and the event", async () => {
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
  noFileNameOrCode(JSON.stringify(event));
  assert.ok(JSON.stringify(event).includes("claude-aaaaaa"));
});

test("scrubbing keeps the words and replaces paths, the file name and one-time codes", () => {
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

test("removing an account deletes it by name, never all of them", async () => {
  const { changes, run, seen } = harness({
    "auth-files": { body: accountList },
  });
  // The delete answers on the same path as the list: the fake proxy answers by path.
  const result = await run(call(removeAccount, { index: SPENT }));
  assert.ok(result._tag === "Success");
  const remove = seen.find(({ method }) => method === "DELETE");
  assert.equal(remove?.url.pathname, "/v0/management/auth-files");
  assert.equal(remove?.url.searchParams.get("name"), claudeSpent.name);
  assert.equal(remove?.url.searchParams.has("all"), false);
  assert.deepEqual([...changes], [["main", FIXTURE_NOW]]);
});

test("an account the proxy does not list fails before anything is written", async () => {
  const { changes, run, seen } = harness({
    "auth-files": { body: accountList },
  });
  const result = await run(
    call(setEnabled, { enabled: true, index: "ffffff0000000000" })
  );
  assert.equal(changes.size, 0);
  assert.ok(
    result._tag === "Failure" && result.failure instanceof AccountNotFound
  );
  assert.ok(seen.every(({ method }) => method === "GET"));
});

test("an account listed without a file name is not found, and no DELETE is sent", async () => {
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

test("the console asset function serves only its two assets", async () => {
  const layer = consolePage(new URL("../ui/dist/", import.meta.url)).pipe(
    Layer.provideMerge(testLayer({ name: "gateway" }))
  );
  const result = await Effect.runPromise(
    Effect.result(
      call(uiContent("gateway"), { path: "gateway/other.js" })
    ).pipe(Effect.provide(layer))
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof UiAssetMissing
  );
  assert.equal(result.failure.path, "gateway/other.js");
});

test("an account's last error leaves the worker without the host's paths or its file name", async () => {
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
