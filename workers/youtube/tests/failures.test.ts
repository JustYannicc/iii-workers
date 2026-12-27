// How the providers fail, on connect's stand-in: what only another route reaches, and connect's and
// YouTube's failures as the watching layer's ServiceFailed.
import assert from "node:assert/strict";

import { SignInRequired } from "connect/contracts";
import type { Sent } from "connect/testing";
import { Effect } from "effect";
import { call, CallFailed } from "iii-effect";
import { test } from "vitest";
import { NotOffered, NotPossible, ServiceFailed } from "watching/backend";

import { watching } from "../src/contracts.ts";
import { failure, ok, page, standIn } from "./fixtures.ts";

test("progress, setting progress and the history refuse with the web session route; marking watched is not possible", async () => {
  const { run, sent } = standIn(() => ok({}));
  for (const refused of [
    failure(await run(call(watching.progress, { item_ids: ["v1"] }))),
    failure(
      await run(
        call(watching.setProgress, { item_id: "v1", position_seconds: 30 })
      )
    ),
    failure(await run(call(watching.history, {}))),
  ]) {
    assert.ok(refused instanceof NotOffered);
    assert.match(refused.route, /youtubei\/v1\/browse/u);
  }
  const watched = failure(
    await run(call(watching.setWatched, { item_id: "v1", watched: true }))
  );
  assert.ok(watched instanceof NotPossible);
  assert.match(watched.reason, /no such switch/u);
  assert.deepEqual(sent, []);
});

test("connect's sign-in failure reaches the layer as sign_in_required with its link", async () => {
  const { run } = standIn(
    new SignInRequired({
      account: "personal",
      reason: "Google ended the sign-in.",
      service: "youtube",
      sign_in_url: "https://engine.example.com/connect/start?service=youtube",
    })
  );
  const refused = failure(
    await run(call(watching.subscriptions, { account: "personal" }))
  );
  assert.ok(refused instanceof ServiceFailed);
  assert.equal(refused.code, "sign_in_required");
  assert.equal(
    refused.sign_in_url,
    "https://engine.example.com/connect/start?service=youtube"
  );
});

test("a token without the write scope asks the person to sign in again, with connect's link", async () => {
  // The reads before the change pass; the change itself is refused for its scope.
  const { run, sent } = standIn((request: Sent) =>
    request.method === "GET"
      ? ok(page([]))
      : {
          body: {
            error: {
              code: 403,
              errors: [
                {
                  domain: "global",
                  message: "Insufficient Permission",
                  reason: "insufficientPermissions",
                },
              ],
              message: "Request had insufficient authentication scopes.",
              status: "PERMISSION_DENIED",
            },
          },
          status: 403,
        }
  );
  const refused = failure(
    await run(call(watching.addToList, { item_id: "v1", list: "PL1" }))
  );
  assert.ok(refused instanceof ServiceFailed);
  assert.equal(refused.code, "sign_in_required");
  assert.equal(
    refused.sign_in_url,
    "http://127.0.0.1:3111/connect/start?service=youtube"
  );
  assert.deepEqual(sent.at(-1)?.service, "youtube-manage");
  assert.equal(sent.at(-1)?.method, "POST");
});

/** How adding a video to a list ends when connect does not answer its requests of this method. */
const silent = async (method: string) => {
  const { run } = standIn(
    ok(page([])),
    {},
    {
      intercept: ({ functionId, payload }, proceed) =>
        functionId === "connect::request" &&
        JSON.stringify(payload).includes(`"method":"${method}"`)
          ? Effect.fail(
              new CallFailed({ code: "TIMEOUT", functionId, message: "late" })
            )
          : proceed,
    }
  );
  return failure(
    await run(call(watching.addToList, { item_id: "v1", list: "PL1" }))
  );
};
test("a change connect did not answer may have been made, and a read says nothing of one", async () => {
  assert.match(
    String(await silent("POST")),
    /connect did not answer\. Nobody can tell whether the change was made/u
  );
  assert.doesNotMatch(String(await silent("GET")), /change/u);
});

/** What adding a video to a list fails with when YouTube answers the change 503 with these headers. */
const inTrouble = async (headers: Readonly<Record<string, string>>) => {
  const { run } = standIn((request: Sent) =>
    request.method === "GET"
      ? ok(page([]))
      : { body: null, headers, status: 503 }
  );
  return String(
    failure(await run(call(watching.addToList, { item_id: "v1", list: "PL1" })))
  );
};
test("a change YouTube had trouble with may have been made, unless it says when to come back", async () => {
  const UNSURE = /Nobody can tell whether the change was made/u;
  assert.match(await inTrouble({}), UNSURE);
  assert.doesNotMatch(await inTrouble({ "retry-after": "30" }), UNSURE);
});

test("a token without the scope, said only as Google's ErrorInfo, asks the person to sign in again too", async () => {
  // The shape every Google API gives (https://google.aip.dev/193), with the reason and the words
  // https://docs.cloud.google.com/docs/authentication/troubleshoot-adc names, and no errors[].
  const { run } = standIn((request: Sent) =>
    request.method === "GET"
      ? ok(page([]))
      : {
          body: {
            error: {
              code: 403,
              details: [
                {
                  "@type": "type.googleapis.com/google.rpc.ErrorInfo",
                  domain: "googleapis.com",
                  metadata: { service: "youtube.googleapis.com" },
                  reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT",
                },
              ],
              message: "Request had insufficient authentication scopes.",
              status: "PERMISSION_DENIED",
            },
          },
          status: 403,
        }
  );
  const refused = failure(
    await run(call(watching.addToList, { item_id: "v1", list: "PL1" }))
  );
  assert.ok(refused instanceof ServiceFailed);
  assert.equal(refused.code, "sign_in_required");
  assert.equal(
    refused.sign_in_url,
    "http://127.0.0.1:3111/connect/start?service=youtube"
  );
  assert.ok(!refused.reason.includes("insufficient authentication scopes"));
});

test("a spent quota is quota_exceeded by YouTube's code, never its words; a missing playlist is not_found", async () => {
  // The lookup before adding finds nothing; the insert meets the spent quota; any other read
  // meets a playlist that is not there.
  const { run } = standIn((request: Sent) => {
    if (request.query?.videoId !== undefined) {
      return ok(page([]));
    }
    return request.method === "POST"
      ? {
          body: {
            error: {
              code: 403,
              errors: [
                {
                  domain: "youtube.quota",
                  message: "quota",
                  reason: "quotaExceeded",
                },
              ],
              message:
                "The request cannot be completed because you have exceeded your quota.",
            },
          },
          status: 403,
        }
      : {
          body: { error: { code: 404, message: "playlistNotFound" } },
          status: 404,
        };
  });
  const quota = failure(
    await run(call(watching.addToList, { item_id: "v1", list: "PL1" }))
  );
  assert.ok(quota instanceof ServiceFailed);
  assert.equal(quota.code, "quota_exceeded");
  assert.match(quota.reason, /quotaExceeded/u);
  assert.ok(!quota.reason.includes("exceeded your quota"));
  const missing = failure(
    await run(call(watching.listItems, { list: "PLgone" }))
  );
  assert.ok(missing instanceof ServiceFailed);
  assert.equal(missing.code, "not_found");
});

/** A 403 from Google with one reason code and its words. */
const refusal = (reason: string, message: string) => ({
  body: {
    error: {
      code: 403,
      errors: [{ domain: "youtube", message, reason }],
      message,
    },
  },
  status: 403,
});

test("a refusal is quota_exceeded by Google's reason code, not by its words", async () => {
  const byCode = standIn(refusal("rateLimitExceeded", "Slow down."));
  const coded = failure(await byCode.run(call(watching.subscriptions, {})));
  assert.ok(coded instanceof ServiceFailed);
  assert.equal(coded.code, "quota_exceeded");
  // A refusal that only mentions a quota is a plain refusal.
  const byWords = standIn(
    refusal("forbidden", "Your quota of patience is spent.")
  );
  const worded = failure(await byWords.run(call(watching.subscriptions, {})));
  assert.ok(worded instanceof ServiceFailed);
  assert.equal(worded.code, "refused");
});

test("a refusal by an API that is switched off says so, by either of Google's codes", async () => {
  const refusals = await Promise.all(
    ["accessNotConfigured", "SERVICE_DISABLED"].map(async (reason) => {
      const { run } = standIn(refusal(reason, "Not used before."));
      return failure(await run(call(watching.subscriptions, {})));
    })
  );
  for (const refused of refusals) {
    assert.ok(refused instanceof ServiceFailed);
    assert.match(refused.reason, /API this needs switched off/u);
  }
});

test("a Google account without a YouTube channel is refused before any read of its own things", async () => {
  const { checks, run, sent } = standIn(ok(page([])), {}, { channel: false });
  const refusals = [
    failure(await run(call(watching.lists, {}))),
    failure(await run(call(watching.subscriptions, {}))),
    failure(
      await run(call(watching.releases, { since: "2026-12-01T00:00:00Z" }))
    ),
    failure(await run(call(watching.listItems, { list: "LL" }))),
  ];
  for (const refused of refusals) {
    assert.ok(refused instanceof ServiceFailed);
    assert.equal(refused.code, "no_channel");
    assert.match(refused.reason, /no YouTube channel/u);
  }
  assert.equal(checks.length, 4);
  assert.deepEqual(sent, []);
});
