import assert from "node:assert/strict";

import { test } from "vitest";

import { googleTools } from "../src/tools.ts";

test("the Workspace choices apply to the current call only", () => {
  const tools = googleTools({
    names: ["list"],
    scopes: ["read"],
    url: "https://example.com/mcp/v1",
  });
  assert.deepEqual(tools.questions, {
    allows: ["ALLOW_ONCE"],
    refuses: ["DENY_ONCE"],
  });
});
