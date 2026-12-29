import assert from "node:assert/strict";

import { Exit, Struct } from "effect";
import { test } from "vitest";

import {
  mcpLoginSignOut,
  mcpLoginStart,
  mcpManagedList,
  mcpServersReconnect,
} from "../src/callees.ts";
import { mcpAccountsManage } from "../src/contracts.ts";
import { mcpAccountsListLive } from "../src/mcp-account-rows.ts";
import { mcpAccountsAddLive } from "../src/mcp-accounts.ts";
import {
  fingerprint,
  login,
  manualServer as server,
  manualWorld as fixture,
} from "./mcp-manual-world.ts";
import { assertNothingElse, CLOUDFLARE, refusalOf } from "./mcp-world.ts";

test("stock lists work without declarations, leave out local programs and disclose no remote metadata", async () => {
  const { list, mcp, made } = fixture([
    Struct.omit(server("notes-work", { auth: "none" }), ["manual"]),
    server("notes-home", { auth: "none", state: "ready" }),
    server("public", { auth: "none", state: "unavailable" }),
    server("process", { transport: "stdio" }),
    server("not valid"),
    server("other-manager", { manual: false }),
    Struct.omit(server("notes-legacy", { state: "ready" }), ["manual"]),
    server("notes-auto", {
      auth: "none",
      state: "connecting",
      login: { pending: true },
    }),
    server("notes-new", { auth: "new_method" }),
  ]);
  mcp.managed = false;
  const rows = await list();
  assert.deepEqual(
    rows.map(({ server: name, auth, state, pending, blocked }) => [
      name,
      auth,
      state,
      pending,
      blocked,
    ]),
    [
      ["notes-auto", "oauth", "connecting", true, undefined],
      ["notes-home", "none", "connected", false, undefined],
      ["notes-legacy", "oauth", "connected", false, "unsupported"],
      ["notes-work", "oauth", "sign_in_again", false, "unsupported"],
      ["other-manager", "oauth", "sign_in_again", false, undefined],
      ["public", "none", "unavailable", false, undefined],
    ]
  );
  assert.doesNotMatch(
    JSON.stringify(rows),
    /private|https|untrusted|diagnostic|eeeeeeeeeeeeeeee/u
  );
  assert.deepEqual(made.events, []);
  assertNothingElse(mcp);
});

test("a fresh read follows the browser through pending, restart, reauthentication and sign-out", async () => {
  const { list, act, native, mcp, declare } = fixture([
    server("notes-work", { auth: "none" }),
    server("notes-home"),
  ]);
  const [home, work] = await list();
  assert.ok(work && home);
  assert.notEqual(home.revision, work.revision);
  assert.deepEqual(work.actions, ["sign_in"]);
  assert.equal(
    refusalOf(await act({ ...home, revision: work.revision }, "sign_in")).code,
    "changed"
  );
  const started = await act(work, "sign_in");
  assert.ok(Exit.isSuccess(started), String(started));
  assert.deepEqual(started.value, { authorize_url: login });
  native.servers = [
    server("notes-work", { auth: "oauth", login: { pending: true } }),
  ];
  const [pending] = await list();
  assert.deepEqual(pending?.actions, ["sign_out"]);
  assert.equal(refusalOf(await act(work, "sign_in")).code, "changed");
  declare([]);
  native.servers = [server("notes-work", { state: "ready", since: 2 })];
  const [ready] = await list();
  assert.ok(ready);
  assert.equal(ready.state, "connected");
  assert.ok(Exit.isSuccess(await act(ready, "reconnect")));
  assert.ok(Exit.isSuccess(await act(ready, "sign_in")));
  mcp.hooked = false;
  assert.equal(refusalOf(await act(ready, "sign_in")).code, "guard_missing");
  assert.ok(Exit.isSuccess(await act(ready, "sign_out")));
  assert.deepEqual(
    native.writes,
    [
      mcpLoginStart.id,
      mcpServersReconnect.id,
      mcpLoginStart.id,
      mcpLoginSignOut.id,
    ].map((functionId) => ({
      functionId,
      payload: { manual_server: "notes-work", manual_fingerprint: fingerprint },
    }))
  );
  assert.deepEqual(mcp.approvals, []);
  assertNothingElse(mcp);
});

test("vault methods retry only the approved connection, including a failed login", async () => {
  const methods = ["bearer", "client_credentials", "header"];
  const { list, act, native, mcp, made } = fixture(
    methods.map((auth, index) =>
      server(`notes-${index}`, { auth, state: "auth_failed" })
    )
  );
  const rows = await list();
  assert.equal(rows.length, 3);
  await Promise.all(
    rows.map(async (row) => {
      assert.deepEqual(row.actions, ["reconnect"]);
      assert.ok(Exit.isFailure(await act(row, "sign_out")));
      assert.ok(Exit.isFailure(await act(row, "sign_in")));
      assert.ok(Exit.isSuccess(await act(row, "reconnect")));
    })
  );
  assert.equal(native.writes.length, 3);
  assert.equal(made.reads, 0);
  assertNothingElse(mcp);
});

test("duplicate, disabled, unapproved and unknown entries cannot be acted on", async () => {
  const { list, act, native } = fixture([
    server("notes-a"),
    server("notes-a", { auth: "none", state: "ready" }),
    server("notes-b", { state: "disabled" }),
    server("notes-c", { approved: false }),
    server("notes-d", { state: "future" }),
    server("notes-e", { state: "unapproved" }),
  ]);
  const rows = await list();
  assert.equal(rows.length, 5);
  assert.equal(rows[0]?.blocked, "conflict");
  await Promise.all(
    rows.map(async (row) => {
      assert.deepEqual(row.actions, []);
      assert.ok(Exit.isFailure(await act(row, "sign_in")));
    })
  );
  assert.deepEqual(native.writes, []);
});

test("a changed entry, missing guard or wrong worker cannot receive the action", async () => {
  const { list, act, mcp, native } = fixture([server("notes-a")]);
  const [row] = await list();
  assert.ok(row);
  native.servers = [server("notes-a", { fingerprint: "b".repeat(64) })];
  assert.equal(refusalOf(await act(row, "sign_in")).code, "changed");
  native.servers = [server("notes-a")];
  mcp.deny = ["mcp::note-*::*", "mcp::notes-a::one"];
  assert.equal(refusalOf(await act(row, "sign_in")).code, "guard_missing");
  mcp.deny = ["mcp::notes-a::*"];
  native.worker = "another";
  assert.equal(refusalOf(await act(row, "sign_in")).code, "cant_check");
  assert.deepEqual(native.writes, []);
});

test("a guard that refuses what nobody named lets a new server be signed in to, and nothing less does", async () => {
  const { list, act, mcp, native } = fixture([server("brand-new")]);
  const blocked = async () => {
    const [first] = await list();
    assert.ok(first);
    return first.blocked;
  };
  assert.equal(await blocked(), "guard_missing");
  mcp.guardMode = "default_deny";
  assert.equal(await blocked(), "guard_missing");
  mcp.readOnlyOnly = ["mcp::brand-new::*"];
  assert.equal(await blocked(), "guard_missing");
  mcp.guardMode = "list";
  mcp.readOnlyOnly = ["mcp::*"];
  assert.equal(await blocked(), "guard_missing");
  mcp.guardMode = "default_deny";
  mcp.hooked = false;
  assert.equal(await blocked(), "guard_missing");
  mcp.hooked = true;
  const [row] = await list();
  assert.ok(row);
  assert.equal(row.blocked, undefined);
  assert.deepEqual(row.actions, ["sign_in"]);
  assert.ok(Exit.isSuccess(await act(row, "sign_in")));
  // The guard's setting may change between the list and the press.
  mcp.readOnlyOnly = [];
  assert.equal(refusalOf(await act(row, "sign_in")).code, "guard_missing");
  assert.equal(native.writes.length, 1);
  assertNothingElse(mcp);
});

test("only a native OAuth code redirect with the listed callback reaches the page", async () => {
  const { list, act, native } = fixture([server("notes-a")]);
  const [row] = await list();
  assert.ok(row);
  await Promise.all(
    [
      "data:text/plain,test",
      login.replace("https:", "http:"),
      login.replace("login.", "name@login."),
      `${login}&redirect_uri=other`,
      `${login}#fragment`,
      `${login}&code=unexpected`,
    ].map(async (url) => {
      const isolated = fixture([server("notes-a")]);
      isolated.native.url = url;
      const error = refusalOf(await isolated.act(row, "sign_in"));
      assert.equal(error.code, "sign_in_unavailable");
      assert.doesNotMatch(JSON.stringify(error), /login.example|unexpected/u);
    })
  );
  native.url = login;
  native.redirect = "https://other.example.org/mcp-client/oauth/callback";
  assert.equal(
    refusalOf(await act(row, "sign_in")).code,
    "sign_in_unavailable"
  );
});

test("a manual prefix never implies ownership and a collision never takes over a managed account", async () => {
  const { run, native, list, act } = fixture(
    [server("cloudflare-lab")],
    [CLOUDFLARE]
  );
  const [lab] = await list();
  assert.ok(lab);
  const added = await run(
    mcpAccountsAddLive.handler({ service: "cloudflare", label: "work" })
  );
  assert.ok(Exit.isSuccess(added), String(added));
  native.servers.push(server("cloudflare-work"));
  const result = await run(mcpAccountsListLive.handler({}));
  assert.ok(Exit.isSuccess(result));
  assert.deepEqual(result.value.manual, [lab]);
  assert.deepEqual(
    result.value.services[0]?.accounts.map(({ server: name, by }) => [
      name,
      by,
    ]),
    [["cloudflare-work", "conflict"]]
  );
  assert.equal(
    refusalOf(await act({ ...lab, server: "cloudflare-work" }, "sign_in")).code,
    "changed"
  );
  assert.equal(mcpAccountsManage.callers, "app");
});

test.each(["https://localhost:4311", "http://127.0.0.1:4311"])(
  "a private sign-in stays at the approved origin %s",
  async (origin) => {
    const { list, act, native } = fixture([
      server("notes-home", { target: `${origin}/mcp` }),
    ]);
    const [row] = await list();
    assert.ok(row);
    native.url = login.replace("https://login.example.org", origin);
    const started = await act(row, "sign_in");
    assert.ok(Exit.isSuccess(started));
    assert.deepEqual(started.value, { authorize_url: native.url });
    native.url = login.replace(
      "https://login.example.org",
      "https://localhost:4411"
    );
    assert.equal(
      refusalOf(await act(row, "sign_in")).code,
      "sign_in_unavailable"
    );
  }
);

test("a fixed MCP declaration keeps its own sign-in without a duplicate manual action", async () => {
  const { list, act, declare, native } = fixture([server("notes-home")]);
  const [before] = await list();
  assert.ok(before);
  declare([
    {
      ...CLOUDFLARE,
      description: {
        ...CLOUDFLARE.description,
        id: "notes",
        auth: { type: "mcp", server: "notes-home" },
      },
    },
  ]);
  assert.deepEqual(await list(), []);
  assert.equal(refusalOf(await act(before, "sign_in")).code, "changed");
  assert.deepEqual(native.writes, []);
});

test("a public server is tried again like any other, and lacks nothing where no sign-in could start", async () => {
  const { list, act, mcp, native } = fixture([
    server("notes-open", { auth: "none", state: "unavailable" }),
  ]);
  const [row] = await list();
  assert.ok(row);
  assert.deepEqual([row.auth, row.actions], ["none", ["reconnect"]]);
  assert.ok(Exit.isSuccess(await act(row, "reconnect")));
  assert.equal(refusalOf(await act(row, "sign_in")).code, "refused");
  assert.equal(refusalOf(await act(row, "sign_out")).code, "refused");
  assert.equal(native.writes.length, 1);
  mcp.deny = [];
  // The press says why, though the row lacks nothing for it.
  assert.equal(refusalOf(await act(row, "reconnect")).code, "guard_missing");
  const [uncovered] = await list();
  assert.deepEqual([uncovered?.actions, uncovered?.blocked], [[], undefined]);
  native.servers = [
    server("notes-open", { auth: "none" }),
    server("notes-open", { auth: "none" }),
  ];
  const [twice] = await list();
  assert.equal(twice?.blocked, "conflict");
});

test("another worker's server is shown as its own, with nothing to do here, once connect knows it isn't connect's", async () => {
  const { list, act, mcp, native } = fixture([
    server("notes-theirs", { manual: false }),
    server("notes-ours", { state: "ready" }),
  ]);
  const rows = await list();
  assert.deepEqual(
    rows.map(({ actions, blocked, owner, server: name }) => [
      name,
      owner,
      actions,
      blocked,
    ]),
    [
      [
        "notes-ours",
        undefined,
        ["sign_out", "sign_in", "reconnect"],
        undefined,
      ],
      ["notes-theirs", "another_worker", [], undefined],
    ]
  );
  const [, theirs] = rows;
  assert.ok(theirs);
  const pressed = await Promise.all(
    (["sign_in", "sign_out", "reconnect"] as const).map(
      async (action) => await act(theirs, action)
    )
  );
  assert.deepEqual(
    pressed.map((exit) => refusalOf(exit).code),
    ["refused", "refused", "refused"]
  );
  assert.deepEqual(native.writes, []);
  // It could be one connect began to add and never wrote down.
  mcp.breaks.set(mcpManagedList.id, "down");
  const [ours, ...others] = await list();
  assert.deepEqual([ours?.server, others], ["notes-ours", []]);
});

test("one of connect's own that it has not written down yet is never called another worker's", async () => {
  const { list, mcp } = fixture(
    [server("cloudflare-new", { manual: false })],
    [CLOUDFLARE]
  );
  assert.deepEqual(await list(), []);
  // mcp-client is just starting, and does not count connect among those it keeps entries for.
  mcp.breaks.set(mcpManagedList.id, "NOT_OWNER");
  assert.deepEqual(await list(), []);
});

test("a server set up by hand says what agents may do with it, and when its open sign-in ends", async () => {
  const ends = Date.UTC(2026, 0, 1, 12);
  const { list, mcp } = fixture([
    server("notes-a", { login: { expires_at: ends, pending: true } }),
    server("other", { login: { expires_at: 1e300, pending: true } }),
  ]);
  const agents = async () => {
    const rows = await list();
    return rows.map((row) => row.agents);
  };
  const rows = await list();
  assert.deepEqual(
    rows.map(({ pending_until: until }) => until),
    ["2026-01-01T12:00:00.000Z", undefined]
  );
  assert.deepEqual(await agents(), ["nothing", "depends"]);
  mcp.deny = [];
  mcp.guardMode = "default_deny";
  mcp.readOnlyOnly = ["mcp::*"];
  assert.deepEqual(await agents(), ["opened", "opened"]);
  mcp.hooked = false;
  assert.deepEqual(await agents(), [undefined, undefined]);
});
