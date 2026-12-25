// The one rule connect approves an MCP server's account by: agent-guard is hooked, and its deny list
// holds exactly mcp::<service id>-*::*, or it refuses what nobody named and holds every MCP tool to
// its mark. Nothing broader or narrower stands in for either.
import assert from "node:assert/strict";

import { Option } from "effect";
import { test } from "vitest";

import { agentsMay, guardCovers, guardGlob } from "../src/mcp-guard.ts";

/** A guard that lets on whatever its deny list does not name. */
const LIST = { hooked: true, mode: "list", readOnlyOnly: ["mcp::*"] } as const;

test("in mode list the guard covers a service only with its exact entry in the deny list", () => {
  assert.equal(guardGlob("cloudflare"), "mcp::cloudflare-*::*");
  assert.ok(
    Option.isNone(
      guardCovers(
        { ...LIST, deny: ["other::*", "mcp::cloudflare-*::*"] },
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
      guardCovers({ ...LIST, deny }, "cloudflare"),
      Option.some({ code: "guard_missing", glob: "mcp::cloudflare-*::*" }),
      deny.join(",")
    );
  }
});

test("one service's entry covers no other service", () => {
  const status = { ...LIST, deny: ["mcp::cloudflare-*::*"] };
  assert.ok(Option.isSome(guardCovers(status, "cloudflare-team")));
  assert.ok(Option.isSome(guardCovers(status, "linear")));
});

test("without the deny entry, a guard that refuses what nobody named covers every service, only with exactly mcp::* held to its mark", () => {
  const named = { ...LIST, deny: [], mode: "default_deny" } as const;
  for (const service of ["cloudflare", "linear"]) {
    assert.ok(Option.isNone(guardCovers(named, service)));
  }
  for (const status of [
    { ...named, mode: "list" as const },
    { ...named, hooked: false },
    { ...named, readOnlyOnly: [] },
    { ...named, readOnlyOnly: ["mcp::cloudflare-*::*", "mcp::*::*", "*"] },
  ]) {
    assert.deepEqual(
      guardCovers(status, "cloudflare"),
      Option.some({ code: "guard_missing", glob: "mcp::cloudflare-*::*" }),
      JSON.stringify(status)
    );
  }
});

test("the deny entry covers its service in either mode, but only on a hooked guard", () => {
  const deny = ["mcp::cloudflare-*::*"];
  for (const mode of ["list", "default_deny"] as const) {
    const status = { deny, hooked: true, mode, readOnlyOnly: [] };
    assert.ok(Option.isNone(guardCovers(status, "cloudflare")));
    assert.ok(
      Option.isSome(guardCovers({ ...status, hooked: false }, "cloudflare"))
    );
  }
});

test("what the page says of agents: closed by any deny of the whole service, opened by name in default_deny, else up to the settings", () => {
  const named = { ...LIST, deny: [], mode: "default_deny" } as const;
  for (const deny of ["mcp::cloudflare-*::*", "mcp::*::*", "mcp::*", "*"]) {
    for (const status of [LIST, named]) {
      assert.equal(
        agentsMay({ ...status, deny: [deny] }, "cloudflare"),
        "nothing"
      );
    }
  }
  // One account or one tool closed leaves the rest to what is opened by name.
  for (const deny of [
    [],
    ["mcp::cloudflare-work::*"],
    ["mcp::cloudflare-*::execute"],
    ["mcp::linear-*::*"],
  ]) {
    assert.equal(agentsMay({ ...named, deny }, "cloudflare"), "opened");
    assert.equal(agentsMay({ ...LIST, deny }, "cloudflare"), "depends");
  }
  assert.equal(
    agentsMay({ ...named, readOnlyOnly: [] }, "cloudflare"),
    "depends"
  );
  // A guard no call goes through holds nobody back, whatever its list says.
  for (const deny of [[], ["mcp::cloudflare-*::*"]]) {
    assert.equal(
      agentsMay({ ...named, deny, hooked: false }, "cloudflare"),
      "depends"
    );
  }
});
