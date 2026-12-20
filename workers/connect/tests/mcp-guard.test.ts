// The one rule connect approves an MCP server's account by: agent-guard's deny list holds exactly
// mcp::<service id>-*::*. Nothing broader or narrower stands in for it today.
import assert from "node:assert/strict";

import { Option } from "effect";
import { test } from "vitest";

import { guardCovers, guardGlob } from "../src/mcp-guard.ts";

test("the guard covers a service only with its exact entry in the deny list", () => {
  assert.equal(guardGlob("cloudflare"), "mcp::cloudflare-*::*");
  assert.ok(
    Option.isNone(
      guardCovers(
        { hooked: true, deny: ["other::*", "mcp::cloudflare-*::*"] },
        "cloudflare"
      )
    )
  );
  for (const deny of [
    [],
    ["mcp::*"],
    ["mcp::*::*"],
    ["mcp::cloudflare-work::*"],
    ["mcp::cloudflare*::*"],
    ["mcp::cloudflare-*::delete_*"],
    ["MCP::cloudflare-*::*"],
    ["!mcp::cloudflare-*::*"],
  ]) {
    assert.deepEqual(
      guardCovers({ deny, hooked: true }, "cloudflare"),
      Option.some({ code: "guard_missing", glob: "mcp::cloudflare-*::*" }),
      deny.join(",")
    );
  }
});

test("one service's entry covers no other service", () => {
  const status = { hooked: true, deny: ["mcp::cloudflare-*::*"] };
  assert.ok(Option.isSome(guardCovers(status, "cloudflare-team")));
  assert.ok(Option.isSome(guardCovers(status, "linear")));
});
