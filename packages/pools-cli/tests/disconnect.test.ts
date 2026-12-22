import assert from "node:assert/strict";

import { test } from "vitest";

import { run } from "../src/cli.ts";
import { adminFixture } from "./admin-fixture.ts";

const command = ["admin", "disconnect", "slot-a"];
const json = "application/json";
const blocked = '{"error":"blocked"}';

const attempt = async (response: Response, expected: RegExp) => {
  const f = adminFixture();
  await f.signed();
  f.replies.push(response);
  await assert.rejects(run(f.rt, command), (error) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, expected);
    assert.doesNotMatch(error.message, /private-detail|slot-a/u);
    return true;
  });
  assert.equal(f.requests.length, 1);
  assert.equal(
    f.requests[0]?.url,
    "https://example.com/pool/v1/accounts/disconnect"
  );
  assert.equal(f.requests[0]?.redirect, "error");
  assert.equal(f.adminRequests.length, 3);
  assert.equal(
    new URL(f.adminRequests[2]?.url ?? "").pathname,
    "/access/v1/logout"
  );
  assert.deepEqual(f.notes, []);
  assert.deepEqual(f.output, []);
};

test.each([
  [400, "invalid_request"],
  [401, "access_denied"],
  [403, "access_denied"],
  [409, "blocked"],
  [413, "request_too_large"],
  [429, "rate_limited"],
] as const)(
  "recognizes a managed disconnect refusal (%i)",
  async (status, error) => {
    await attempt(
      Response.json({ error }, { status }),
      /No change was made by this attempt/u
    );
  }
);

const unknown =
  /^Disconnect unconfirmed\..*pool_account_audit.*pool_admin_audit.*safe before any new sign-in/u;
test.each([
  [503, '{"error":"managed_unavailable"}', json],
  [503, null, json],
  [503, "<html>private-detail</html>", "text/html"],
  [500, blocked, json],
  [409, blocked, "text/plain"],
  [409, blocked, "application/json, text/plain"],
  [409, null, json],
  [409, '{"error":"blocked"', json],
  [409, '{"error":"conflict"}', json],
  [409, '{"error":"private-detail","error":"blocked"}', json],
  [409, '{"error":"blocked","extra":"private-detail"}', json],
  [409, '{"error":{"code":"blocked"}}', json],
  [409, ` ${blocked}`, json],
  [409, `${blocked}\n`, json],
  [409, "x".repeat(16_385), json],
  [400, blocked, json],
  [401, null, json],
  [403, '{"error":"access_denied"} ', json],
  [404, null, json],
  [413, null, json],
  [429, null, json],
  [200, '{"state":"disconnecting","state":"disconnected"}', json],
  [200, '{"state":"disconnected"}', "text/plain"],
] as const)(
  "keeps an unexpected disconnect reply unconfirmed (%i, case %#)",
  async (status, body, type) => {
    await attempt(
      new Response(body, { status, headers: { "content-type": type } }),
      unknown
    );
  }
);

test("a length mismatch cannot confirm a refusal", async () => {
  await attempt(
    new Response(blocked, {
      status: 409,
      headers: {
        "content-type": json,
        "content-length": String(blocked.length + 1),
      },
    }),
    unknown
  );
});

test("a failed body read cannot confirm a refusal even after all expected bytes", async () => {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(Buffer.from(blocked));
    },
    pull(controller) {
      controller.error(new Error("private-detail"));
    },
  });
  await attempt(
    new Response(body, { status: 409, headers: { "content-type": json } }),
    unknown
  );
});
