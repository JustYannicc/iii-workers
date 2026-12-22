import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { test } from "vitest";

import { run } from "../src/cli.ts";
import { adminFixture } from "./admin-fixture.ts";

const json = "application/json";
const refusal = '{"error":"managed_unavailable"}';
const reference = randomUUID();
const operations = [
  {
    name: "policy",
    command: [
      "admin",
      "models",
      "set",
      "provider",
      "model",
      "disable",
      "--revision",
      "17",
    ],
    rejected: /Policy change was not applied/u,
    ambiguous: '{"revision":18,"revision":17}',
    unknown: /Policy change unconfirmed.*admin models.*audit log/u,
  },
  {
    name: "revoke",
    command: ["admin", "revoke", reference],
    rejected: /Service unavailable.*Start a new command later/u,
    ambiguous: '{"revoked":false,"revoked":true}',
    unknown: /Key revocation unconfirmed.*admin keys.*audit log/u,
  },
];

for (const { name, command, rejected, unknown, ambiguous } of operations) {
  test(`${name} cannot confirm a duplicate success field`, async () => {
    const f = adminFixture();
    await f.signed();
    f.replies.push(
      new Response(ambiguous, { headers: { "content-type": json } })
    );
    await assert.rejects(run(f.rt, command), unknown);
    assert.equal(f.requests.length, 1);
    assert.deepEqual(f.notes, []);
  });
  test.each([
    [refusal, json, rejected],
    [null, json, unknown],
    ["<html>private-detail</html>", "text/html", unknown],
    [refusal, "text/plain", unknown],
    [refusal.slice(0, -1), json, unknown],
    [` ${refusal}`, json, unknown],
    [`\uFEFF${refusal}`, json, unknown],
    [
      '{"error":"outcome_unknown","error":"managed_unavailable"}',
      json,
      unknown,
    ],
    [
      '{"error":"managed_unavailable","detail":"private-detail"}',
      json,
      unknown,
    ],
    ['{"error":"unavailable"}', json, unknown],
  ] as const)(
    `${name} requires a complete managed 503 before reporting refusal (case %#)`,
    async (body, type, expected) => {
      const f = adminFixture();
      await f.signed();
      f.replies.push(
        new Response(body, { status: 503, headers: { "content-type": type } })
      );
      await assert.rejects(run(f.rt, command), (error) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, expected);
        assert.ok(!error.message.includes(reference));
        assert.doesNotMatch(error.message, /private-detail/u);
        return true;
      });
      assert.equal(f.requests.length, 1);
      assert.equal(
        f.adminRequests.at(-1)?.url,
        "https://example.com/access/v1/logout"
      );
      assert.deepEqual(f.notes, []);
      assert.deepEqual(f.output, []);
    }
  );
}
