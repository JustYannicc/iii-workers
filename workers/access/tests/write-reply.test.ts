import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

import { Predicate } from "effect";
import { test } from "vitest";

import type { Reply } from "../src/directory.ts";
import { DeniedError } from "../src/error.ts";
import { dispatch } from "../src/server.ts";

const request = async (method: string, path: string, handle: () => Reply) => {
  const server = createServer((req, res) => {
    dispatch(
      req,
      res,
      async () => await Promise.resolve().then(handle),
      path.startsWith("/scim/")
    ).catch(() => res.destroy());
  });
  server.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    assert.ok(address !== null && !Predicate.isString(address));
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`, {
      method,
    });
    return {
      status: response.status,
      type: response.headers.get("content-type"),
      location: response.headers.get("location"),
      body: await response.text(),
    };
  } finally {
    server.close();
    server.closeAllConnections();
  }
};

const lost = () => {
  throw new Error("private detail");
};
const brokenReply = () => ({
  status: 200,
  body: {
    toJSON() {
      throw new DeniedError(503, "private detail");
    },
  },
});

const scimError = (status: number) =>
  JSON.stringify({
    schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"],
    status: String(status),
    detail:
      status === 500
        ? "Check the directory before repeating the change."
        : undefined,
  });

test.each([
  ["POST", "/scim/v2/Users"],
  ["PUT", "/scim/v2/Groups/123"],
  ["PATCH", "/scim/v2/Users/123"],
  ["DELETE", "/scim/v2/Groups/123"],
  ["POST", "/internal/keys/revoke"],
  ["POST", "/internal/tools/consume"],
  ["POST", "/access/v1/logout"],
] as const)(
  "a lost %s %s result cannot prove refusal",
  async (method, path) => {
    const directory = path.startsWith("/scim/");
    const expected = {
      status: 500,
      type: directory ? "application/scim+json" : "application/json",
      location: null,
      body: directory ? scimError(500) : '{"error":"outcome_unknown"}',
    };
    assert.deepEqual(await request(method, path, lost), expected);
    assert.deepEqual(await request(method, path, brokenReply), expected);
  }
);

test("a failed SCIM response drops the location of the successful edit", async () => {
  const result = await request("POST", "/scim/v2/Users", () => ({
    status: 9999,
    location: "/private",
    body: {},
  }));
  assert.equal(result.status, 500);
  assert.equal(result.location, null);
  assert.equal(result.body, scimError(500));
});

test("reads stay unavailable and explicit handler refusals survive", async () => {
  const read = await request("GET", "/scim/v2/Users", lost);
  assert.equal(read.status, 503);
  assert.equal(read.body, scimError(503));
  const reads = ["/internal/verify", "/internal/tools", "/internal/session"];
  await Promise.all(
    reads.map(async (path) => {
      const result = await request("POST", path, lost);
      assert.equal(result.status, 503);
      assert.equal(result.body, '{"error":"unavailable"}');
    })
  );
  const refusal = await request("POST", "/internal/keys/revoke", () => {
    throw new DeniedError(404, "key_missing");
  });
  assert.equal(refusal.status, 404);
  assert.equal(refusal.body, '{"error":"key_missing"}');
});
