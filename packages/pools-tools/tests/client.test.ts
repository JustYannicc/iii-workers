import assert from "node:assert/strict";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { isString } from "effect/Predicate";
import { test } from "vitest";

import { weekOf } from "../src/catalog.ts";
import { preview, upload } from "../src/client.ts";
import { drain, observe, settings } from "../src/local.ts";
import { derive } from "../src/signal.ts";

const canary = "private-canary";
const bindings = [
  { client: "codex", alias: "old", domain: "mcp.atlassian.com" },
  { client: "codex", alias: "renamed", package: "mcp-atlassian" },
  { client: "codex", alias: "other", domain: "gitlab.com" },
  {
    client: "codex",
    alias: "idle",
    package: "@modelcontextprotocol/server-github",
  },
  {
    client: "codex",
    alias: "mapped",
    connector: "jira",
    actions: { [canary]: "get_issue" },
  },
  { client: "codex", alias: "internal", source: "service" },
  { client: "claude", alias: "old", domain: "mcp.atlassian.com" },
] as const;
const signal = (alias: string, action = "search_issues") => ({
  hook_event_name: "PostToolUse",
  tool_name: `mcp__${alias}__${action}`,
  tool_use_id: canary,
  session_id: canary,
  cwd: canary,
  tool_input: { url: `https://example.org/${canary}` },
  tool_response: { content: [{ type: "text", text: canary }], isError: false },
});
const success = {
  ...signal("old"),
  mcp_server: { name: "old", source: "user" },
  tool_response: [{ type: "text", text: canary }],
};
const failure = {
  hook_event_name: "PostToolUseFailure",
  tool_name: success.tool_name,
  tool_use_id: canary,
  mcp_server: success.mcp_server,
  error: canary,
  is_interrupt: false,
};

test("only terminal MCP outcomes count, excluding outer calls, interruptions and authorization", () => {
  for (const event of [
    { ...signal("old"), hook_event_name: "PreToolUse" },
    { ...signal("old"), hook_event_name: "PermissionDenied" },
    { ...signal("old"), hook_event_name: "Progress" },
    { ...signal("old"), tool_name: "Bash" },
    { ...signal("old"), tool_response: { content: [], isError: true } },
    { ...signal("old"), tool_response: "denied" },
    signal("internal"),
    signal("unmapped", "iii_call"),
    signal("unmapped", "call"),
    signal("old", "iii_observe"),
    signal("old", "ambiguous__name"),
    failure,
  ]) {
    assert.equal(
      derive("codex", bindings, JSON.stringify(event), 0),
      undefined
    );
  }
  for (const event of [
    { ...failure, is_interrupt: true },
    { ...failure, hook_event_name: "PermissionDenied" },
    { ...success, mcp_server: { name: "different" } },
    { ...success, tool_response: "error" },
  ]) {
    assert.equal(
      derive("claude", bindings, JSON.stringify(event), 0),
      undefined
    );
  }
  assert.equal(derive("claude", bindings, "{", 0), undefined);
});

test("only reviewed labels reach disk and export, even after renaming or mapping an unknown tool", async ({
  onTestFinished,
}) => {
  const home = mkdtempSync(path.join(tmpdir(), "counter-"));
  onTestFinished(() => {
    rmSync(home, { recursive: true, force: true });
  });
  const folder = path.join(home, ".config", "pools");
  mkdirSync(folder, { recursive: true });
  const origin = "https://example.org";
  const config = path.join(folder, "tools.json");
  const now = Date.now();
  const week = weekOf(now);
  writeFileSync(config, JSON.stringify({ enabled: true, origin, bindings }));
  for (const event of [
    signal("old"),
    signal("renamed"),
    signal("other"),
    signal("internal"),
    signal("mapped", canary),
    signal(canary, canary),
    signal("old", canary),
  ]) {
    observe(home, "codex", JSON.stringify(event), now);
  }
  observe(home, "claude", JSON.stringify(success), now);
  observe(home, "claude", JSON.stringify(failure), now);
  const location = settings(home);
  assert.ok(location);
  assert.equal(readFileSync(location.path).includes(canary), false);
  assert.equal(JSON.stringify(preview()).includes(canary), false);
  assert.equal(
    await upload("https://example.net", "test", home),
    "unavailable"
  );
  const rows = drain(location.path, now);
  assert.deepEqual(rows, [
    { week, connector: "jira", action: "search_issues", count: 4 },
    { week, connector: "gitlab", action: "search_issues", count: 1 },
    { week, connector: "jira", action: "get_issue", count: 1 },
    { week, connector: "unknown", action: "unknown", count: 2 },
  ]);
  assert.equal(await upload(origin, "test", home), "empty");
  writeFileSync(config, JSON.stringify({ enabled: false, origin, bindings }));
  assert.equal(await upload(origin, "test", home), "unavailable");
});

test("an interrupted upload never resends drained observations with another key", async ({
  onTestFinished,
}) => {
  const home = mkdtempSync(path.join(tmpdir(), "counter-"));
  let attempts = 0;
  const peer = createServer((socket) => {
    attempts += 1;
    socket.destroy();
  });
  onTestFinished(() => {
    peer.close();
    rmSync(home, { recursive: true, force: true });
  });
  peer.listen(0, "127.0.0.1");
  await once(peer, "listening");
  const address = peer.address();
  assert.ok(address !== null && !isString(address));
  const origin = `https://127.0.0.1:${address.port}`;
  const folder = path.join(home, ".config", "pools");
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    path.join(folder, "tools.json"),
    JSON.stringify({ enabled: true, origin, bindings })
  );
  const record = () => {
    observe(home, "claude", JSON.stringify(success), Date.now());
  };
  record();
  assert.equal(await upload(origin, "first", home), "unavailable");
  assert.equal(await upload(origin, "second", home), "empty");
  assert.equal(attempts, 1);
  record();
  assert.equal(await upload(origin, "third", home), "unavailable");
  assert.equal(attempts, 2);
});

test("ambiguous aliases stay unnamed and Claude may omit the interruption flag", () => {
  const event = JSON.stringify({ ...failure, is_interrupt: undefined });
  assert.equal(derive("claude", bindings, event, 0)?.failures, 1);
  assert.equal(
    derive("claude", [...bindings, ...bindings], event, 0)?.connector,
    "unknown"
  );
});

test("dispatcher discovery stays out, even with an unknown alias, and direct servers may share names", () => {
  for (const name of ["call", "skills", "search", "describe", "iii_call"]) {
    for (const alias of ["internal", "unbound"]) {
      assert.equal(
        derive("codex", bindings, JSON.stringify(signal(alias, name)), 0),
        undefined
      );
    }
  }
  const direct = [
    {
      client: "codex",
      source: "client",
      alias: "direct",
      connector: "gitlab",
      actions: { call: "get_issue" },
    },
  ] as const;
  assert.equal(
    derive("codex", direct, JSON.stringify(signal("direct", "call")), 0)
      ?.action,
    "get_issue"
  );
});
