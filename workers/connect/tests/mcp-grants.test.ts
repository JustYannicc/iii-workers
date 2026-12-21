import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { CurrentInvocation } from "iii-effect";
import { test } from "vitest";

import {
  mcpGrantsGrant,
  mcpGrantsStop,
  mcpGrantsList,
} from "../src/contracts.ts";
import { mcpAccountsListLive } from "../src/mcp-account-rows.ts";
import {
  mcpAccountsAddLive,
  mcpAccountsSignInLive,
  mcpAccountsSignOutLive,
  mcpAccountsRemoveLive,
} from "../src/mcp-accounts.ts";
import {
  mcpGrantsListLive,
  mcpGrantsGrantLive,
  mcpGrantsStopLive,
} from "../src/mcp-grants.ts";
import { assertNothingElse, mcpWorld, refusalOf } from "./mcp-world.ts";

const work = { label: "work", service: "cloudflare" };
const server = "cloudflare-work";
const generation = "a".repeat(32);
// mcp-client fingerprints the canonical auth and url fields of this entry.
const fingerprint =
  "074a00aff2d0168494bd87f2e67b7ef6446b63e9979a044fb92aa57b23940e58";

const signedIn = async () => {
  const world = mcpWorld();
  const added = await world.run(mcpAccountsAddLive.handler(work));
  assert.ok(Exit.isSuccess(added), String(added));
  const entry = world.mcp.servers.get(server);
  assert.ok(entry);
  assert.equal(entry.fingerprint, fingerprint);
  entry.state = "ready";
  entry.generation = generation;
  return { ...world, entry };
};

test("the page offers access to this sign-in without granting it", async () => {
  const { run } = await signedIn();
  const listed = await run(mcpAccountsListLive.handler({}));
  assert.ok(Exit.isSuccess(listed));
  const access = listed.value.services[0]?.accounts[0]?.access;
  assert.equal(access?.state, "off");
  assert.equal(access?.generation, generation);
});

const list = (worker = "mcp-access") =>
  mcpGrantsListLive.handler({}).pipe(
    Effect.provideService(CurrentInvocation, {
      caller: { function: undefined, invocation: undefined, worker },
      functionId: "connect::mcp-grants::list",
      invocationId: "test",
      within: undefined,
    })
  );

const offered = async () => {
  const world = await signedIn();
  const listed = await world.run(mcpAccountsListLive.handler({}));
  assert.ok(Exit.isSuccess(listed));
  const access = listed.value.services[0]?.accounts[0]?.access;
  assert.equal(access?.generation, generation);
  const grant = () =>
    mcpGrantsGrantLive.handler({
      label: "work",
      service: "cloudflare",
      generation,
      revision: access.revision,
    });
  return { ...world, grant };
};

test("only mcp-access reads the recorded binding, and stopping needs no live worker or sign-out", async () => {
  const { run, mcp, grant, entry } = await offered();
  const result = await run(
    Effect.gen(function* check() {
      const before = yield* list();
      yield* grant();
      const stranger = yield* Effect.flip(list("other"));
      const after = yield* list();
      mcp.running = false;
      yield* mcpGrantsStopLive.handler({
        service: "cloudflare",
        label: "work",
      });
      return { before, after, stranger, end: yield* list() };
    })
  );
  assert.ok(Exit.isSuccess(result), String(result));
  const { before, after, stranger, end } = result.value;
  assert.deepEqual(before.grants, []);
  assert.equal(stranger._tag, "NotOwnerOf");
  const grantedAt = after.grants[0]?.granted_at;
  assert.ok(Number.isFinite(grantedAt));
  assert.deepEqual(after.grants, [
    {
      ...work,
      server,
      agents: ["*"],
      granted_at: grantedAt,
      binding: { generation, fingerprint, identity: null },
    },
  ]);
  assert.deepEqual(end.grants, []);
  assert.equal(entry.state, "ready");
  mcp.running = true;
  assert.equal(refusalOf(await run(grant())).code, "grant_changed");
  assertNothingElse(mcp);
});

test.each(["sign out", "remove"])("%s forgets the grant", async (action) => {
  const { run, grant } = await offered();
  assert.ok(Exit.isSuccess(await run(grant())));
  const exit =
    action === "sign out"
      ? await run(mcpAccountsSignOutLive.handler(work))
      : await run(mcpAccountsRemoveLive.handler(work));
  assert.equal(exit._tag, "Success");
  const listed = await run(list());
  assert.ok(Exit.isSuccess(listed));
  assert.deepEqual(listed.value.grants, []);
});

test("a different generation cannot be confirmed from an old page or inherit a grant", async () => {
  const { run, entry, grant, mcp } = await offered();
  entry.generation = "b".repeat(32);
  assert.equal(refusalOf(await run(grant())).code, "grant_changed");
  entry.generation = generation;
  assert.ok(Exit.isSuccess(await run(grant())));
  const current = await run(mcpAccountsListLive.handler({}));
  assert.ok(Exit.isSuccess(current));
  assert.equal(
    current.value.services[0]?.accounts[0]?.access?.state,
    "granted"
  );
  entry.generation = "c".repeat(32);
  const page = await run(mcpAccountsListLive.handler({}));
  assert.ok(Exit.isSuccess(page));
  const access = page.value.services[0]?.accounts[0]?.access;
  assert.equal(access?.state, "previous");
  assert.equal(access.generation, entry.generation);
  const old = await run(list());
  assert.ok(Exit.isSuccess(old));
  assert.equal(old.value.grants[0]?.binding.generation, generation);
  const again = await run(
    mcpGrantsGrantLive.handler({
      service: "cloudflare",
      label: "work",
      generation: entry.generation,
      revision: access.revision,
    })
  );
  assert.ok(Exit.isSuccess(again));
  const fresh = await run(list());
  assert.ok(Exit.isSuccess(fresh));
  assert.equal(fresh.value.grants.length, 1);
  assert.equal(fresh.value.grants[0]?.binding.generation, entry.generation);
  assertNothingElse(mcp);
});

test.each([
  "INVALID_ENTRY",
  "NOT_OWNER",
  "MANUAL_CONFLICT",
  "UNAVAILABLE",
  "missing",
  "undecodable",
] as const)(
  "a binding refusal (%s) leaves a signed-in account usable without a grant",
  async (code) => {
    const { run, mcp, grant, entry } = await offered();
    mcp.breaks.set("mcp-client::managed::binding", code);
    assert.ok(Exit.isFailure(await run(grant())));
    const page = await run(mcpAccountsListLive.handler({}));
    assert.ok(Exit.isSuccess(page));
    const row = page.value.services[0]?.accounts[0];
    assert.equal(row?.state, "connected");
    assert.equal(row.access, undefined);
    const empty = await run(list());
    assert.ok(Exit.isSuccess(empty));
    assert.deepEqual(empty.value.grants, []);
    assert.equal(entry.state, "ready");
    assertNothingElse(mcp);
  }
);

test("granting rechecks the literal deny rule, ownership, fingerprint and sign-in", async () => {
  const { run, grant, mcp, entry } = await offered();
  mcp.hooked = false;
  assert.equal(refusalOf(await run(grant())).code, "guard_missing");
  mcp.hooked = true;
  mcp.deny = ["mcp::*"];
  assert.equal(refusalOf(await run(grant())).code, "guard_missing");
  mcp.deny = ["mcp::cloudflare-*::*"];
  mcp.conflicts.add(server);
  assert.equal(refusalOf(await run(grant())).code, "set_up_by_hand");
  mcp.conflicts.clear();
  mcp.servers.set(server, { ...entry, fingerprint: "e".repeat(64) });
  assert.equal(refusalOf(await run(grant())).code, "changed");
  mcp.servers.set(server, entry);
  entry.state = "needs_login";
  assert.ok(Exit.isFailure(await run(grant())));
  entry.state = "ready";
  entry.generation = "a".repeat(31);
  assert.ok(Exit.isFailure(await run(grant())));
  const empty = await run(list());
  assert.ok(Exit.isSuccess(empty));
  assert.deepEqual(empty.value.grants, []);
  assertNothingElse(mcp);
});

test("a removal interrupted after sign-out cannot revive a grant", async () => {
  const { run, grant, mcp } = await offered();
  assert.ok(Exit.isSuccess(await run(grant())));
  mcp.breaks.set("mcp-client::managed::remove", "UNAVAILABLE");
  assert.equal(
    refusalOf(await run(mcpAccountsRemoveLive.handler(work))).step,
    "remove"
  );
  const empty = await run(list());
  assert.ok(Exit.isSuccess(empty));
  assert.deepEqual(empty.value.grants, []);
  assertNothingElse(mcp);
});

test("a stalled binding still leaves the account and its stop control available", async () => {
  const { run, mcp, grant } = await offered();
  assert.ok(Exit.isSuccess(await run(grant())));
  mcp.breaks.set("mcp-client::managed::binding", "unresponsive");
  const page = await run(mcpAccountsListLive.handler({}));
  assert.ok(Exit.isSuccess(page));
  const row = page.value.services[0]?.accounts[0];
  assert.equal(row?.state, "connected");
  assert.equal(row.access?.state, "unknown");
  assert.equal(row.access.generation, undefined);
});

test("only the page can change grants and no grant call is observable", () => {
  for (const spec of [mcpGrantsGrant, mcpGrantsStop]) {
    assert.equal(spec.callers, "app");
    assert.deepEqual(spec.visibility, ["app"]);
  }
  for (const { observable, internal } of [
    mcpGrantsGrant,
    mcpGrantsStop,
    mcpGrantsList,
  ]) {
    assert.equal(observable, false);
    assert.equal(internal, true);
  }
});

test("resuming after removal failed at sign-out never restores agent access", async () => {
  const { run, grant, mcp } = await offered();
  assert.ok(Exit.isSuccess(await run(grant())));
  mcp.breaks.set("mcp-client::login::sign-out", "down");
  assert.equal(
    refusalOf(await run(mcpAccountsRemoveLive.handler(work))).step,
    "sign_out"
  );
  mcp.breaks.clear();
  assert.ok(Exit.isSuccess(await run(mcpAccountsSignInLive.handler(work))));
  const after = await run(list());
  assert.ok(Exit.isSuccess(after));
  assert.equal(after.value.grants.length, 0);
});

test("a sign-out without an answer still clears local access and reports the failure", async () => {
  const { run, grant, mcp } = await offered();
  assert.ok(Exit.isSuccess(await run(grant())));
  mcp.breaks.set("mcp-client::login::sign-out", "down");
  assert.equal(
    refusalOf(await run(mcpAccountsSignOutLive.handler(work))).code,
    "cant_check"
  );
  const after = await run(list());
  assert.ok(Exit.isSuccess(after));
  assert.deepEqual(after.value.grants, []);
});

test("a second label with the same fingerprint has its own decision", async () => {
  const { run, grant, mcp } = await offered();
  assert.ok(Exit.isSuccess(await run(grant())));
  const home = { label: "home", service: "cloudflare" } as const;
  assert.ok(Exit.isSuccess(await run(mcpAccountsAddLive.handler(home))));
  const other = mcp.servers.get("cloudflare-home");
  assert.ok(other);
  other.state = "ready";
  other.generation = "b".repeat(32);
  const page = await run(mcpAccountsListLive.handler({}));
  assert.ok(Exit.isSuccess(page));
  assert.deepEqual(
    page.value.services[0]?.accounts.map((row) => [
      row.label,
      row.access?.state,
    ]),
    [
      ["home", "off"],
      ["work", "granted"],
    ]
  );
  assert.ok(Exit.isSuccess(await run(mcpGrantsStopLive.handler(home))));
  const left = await run(list());
  assert.ok(Exit.isSuccess(left));
  assert.deepEqual(
    left.value.grants.map((item) => item.server),
    [server]
  );
});
