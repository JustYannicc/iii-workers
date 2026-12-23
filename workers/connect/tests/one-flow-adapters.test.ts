// What connect says of an MCP server's accounts and of a service whose own worker signs people in, as
// the data of the one flow: the same four states, and only what the data vouches for.
import assert from "node:assert/strict";

import { test } from "vitest";

import { McpAccountState } from "../src/contracts.ts";
import type { ManualAccount, McpAccountRow } from "../ui/src/mcp-accounts.ts";
import { menuOf } from "../ui/src/one-flow/flow.ts";
import {
  manualAccountFrom,
  mcpAccountsFrom,
  mcpServiceFrom,
} from "../ui/src/one-flow/from-mcp.ts";
import {
  stepServiceFrom,
  stepStanding,
} from "../ui/src/one-flow/from-steps.ts";
import { IDLE } from "../ui/src/steps.ts";
import type { StepRow } from "../ui/src/steps.ts";

const account = (state: McpAccountRow["state"]): McpAccountRow => ({
  by: "connect",
  label: "main",
  server: "notes-main",
  state,
});
const server = (...accounts: McpAccountRow[]) => ({
  id: "notes",
  name: "Notes",
  row: {
    accounts,
    guard: "ready",
    guard_glob: "mcp::notes-*::*",
    mcp_client: "ready",
    service: "notes",
  } as const,
});
const CHAT: StepRow = {
  accounts: [],
  accounts_kept: "several",
  id: "chat",
  name: "Chat",
  reach: "running",
  worker: "chat",
};

test("an MCP account never says when it was checked: nothing asks the server itself", () => {
  for (const state of McpAccountState.literals) {
    const [shown] = mcpAccountsFrom(server(account(state)));
    assert.equal(shown?.status.workedAt, undefined, state);
    assert.equal(shown?.status.unanswered, undefined, state);
  }
});

/** An account mcp-client is connecting, as its row says it with this under way. */
const stateOf = (now?: Parameters<typeof mcpAccountsFrom>[1]) =>
  mcpAccountsFrom(server(account("connecting")), now)[0]?.status.state;

test("an open sign-in waits for the person, whatever else is under way", () => {
  assert.equal(stateOf(), "checking");
  assert.equal(stateOf({ waiting: "notes-main" }), "needs_sign_in");
  assert.equal(stateOf({ waiting: "notes-work" }), "checking");
  const manual: ManualAccount = {
    actions: ["sign_out"],
    approved: true,
    auth: "oauth",
    pending: true,
    revision: "a".repeat(64),
    server: "notes",
    state: "connecting",
  };
  assert.equal(manualAccountFrom(manual).status.state, "needs_sign_in");
  assert.equal(
    manualAccountFrom({ ...manual, pending: false }).status.state,
    "checking"
  );
});

test("both have every service's menu, without an app nobody can change", () => {
  const entries = ["rename", "again", "uses", "limits", "remove"];
  assert.deepEqual(menuOf(mcpServiceFrom(server(), false), true), entries);
  assert.deepEqual(menuOf(stepServiceFrom(CHAT), true), entries);
});

test("a step sign-in that left no account ends the dialog without a word", () => {
  const ended = {
    accounts: [],
    before: new Set<string>(),
    own: undefined,
    phase: IDLE,
    service: "Chat",
  };
  assert.deepEqual(stepStanding({ ...ended, reading: true }), {
    type: "checking",
  });
  assert.equal(stepStanding({ ...ended, reading: false }), undefined);
});
