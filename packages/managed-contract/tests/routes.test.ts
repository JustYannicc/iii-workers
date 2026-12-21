import assert from "node:assert/strict";

import { test } from "vitest";

import {
  handoverRoutes,
  isHandoverPath,
  handoverRoute,
} from "../src/routes.ts";

test("the handover table pins every POST, bearer kind, size caps and deadline", () => {
  const rows = [
    ["access/v1/device/start", "none", 4096, 16_384, 10_000],
    ["access/v1/device/poll", "none", 4096, 16_384, 10_000],
    ["access/v1/keys/issue", "session", 4096, 16_384, 10_000],
    ["access/v1/keys/rotate", "session", 4096, 16_384, 10_000],
    ["access/v1/logout", "session", 4096, 16_384, 10_000],
    ["access/v1/tools", "tools", 16_384, 16_384, 10_000],
    ["access/v1/keys/list", "admin", 4096, 16_384, 10_000],
    ["access/v1/keys/revoke", "admin", 4096, 16_384, 10_000],
    ["pool/v1/sign-in/start", "admin", 4096, 16_384, 30_000],
    ["pool/v1/sign-in/complete", "admin", 4096, 16_384, 30_000],
    ["pool/v1/models/set-enabled", "admin", 4096, 16_384, 15_000],
    ["pool/v1/models/policy", "admin", 4096, 65_536, 15_000],
    ["access/v1/admin/start", "none", 4096, 16_384, 10_000],
    ["access/v1/admin/complete", "none", 4096, 16_384, 10_000],
    ["pool/v1/sign-in/status", "admin", 4096, 16_384, 15_000],
    ["pool/v1/accounts/disconnect", "admin", 4096, 16_384, 150_000],
  ] as const;
  assert.deepEqual(
    handoverRoutes,
    rows.map(([path, bearer, maxBodyBytes, maxReplyBytes, deadlineMs]) => ({
      path: `/${path}`,
      bearer,
      maxBodyBytes,
      maxReplyBytes,
      deadlineMs,
    }))
  );
  for (const row of handoverRoutes) {
    assert.ok(isHandoverPath(row.path));
    assert.equal(handoverRoute(row.path), row);
    for (const other of [
      `${row.path}?`,
      `${row.path}/`,
      `${row.path}#`,
      `/${row.path}`,
      `/.${row.path}`,
      row.path.toUpperCase(),
      row.path.replace("v1", "%761"),
      `https://example.invalid${row.path}`,
    ]) {
      assert.equal(isHandoverPath(other), false);
    }
  }
  assert.equal(isHandoverPath(undefined), false);
});
