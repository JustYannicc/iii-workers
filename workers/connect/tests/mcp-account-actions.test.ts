import assert from "node:assert/strict";

import { setUpByHand } from "connect/testing";
import { Effect, Exit, Option } from "effect";
import { test } from "vitest";

import { mcpAccounts } from "../src/mcp-account-records.ts";
import { mcpAccountsListLive } from "../src/mcp-account-rows.ts";
import {
  mcpAccountsAddLive,
  mcpAccountsRemoveLive,
  mcpAccountsSignInLive,
  mcpAccountsSignOutLive,
} from "../src/mcp-accounts.ts";
import {
  assertNothingElse,
  CLOUDFLARE,
  MCP_URL,
  mcpWorld,
  refusalOf,
} from "./mcp-world.ts";

const work = { label: "work", service: "cloudflare" };

test("a waiting service stops both sign-in paths before mcp-client and still allows cleanup", async () => {
  const { mcp, run, declare } = mcpWorld();
  assert.ok(Exit.isSuccess(await run(mcpAccountsAddLive.handler(work))));
  const reason = "Sign-in is temporarily unavailable.";
  declare([
    {
      ...CLOUDFLARE,
      description: {
        ...CLOUDFLARE.description,
        connecting: { not_yet: reason },
      },
    },
  ]);
  mcp.calls.length = 0;
  const result = await run(
    Effect.all([
      Effect.flip(mcpAccountsAddLive.handler(work)),
      Effect.flip(mcpAccountsSignInLive.handler(work)),
    ])
  );
  assert.ok(Exit.isSuccess(result), String(result));
  for (const failure of result.value) {
    assert.equal(failure._tag, "SignInFailed");
    assert.equal(failure.reason, reason);
  }
  assert.ok(!mcp.calls.some((id) => id.startsWith("mcp-client::")));
  assert.ok(Exit.isSuccess(await run(mcpAccountsSignOutLive.handler(work))));
  assert.ok(Exit.isSuccess(await run(mcpAccountsRemoveLive.handler(work))));
});

test("losing the guard stops a fresh sign-in but still allows sign-out and removal", async () => {
  const { mcp, run } = mcpWorld();
  assert.ok(Exit.isSuccess(await run(mcpAccountsAddLive.handler(work))));
  mcp.calls.length = 0;
  mcp.hooked = false;
  assert.equal(
    refusalOf(await run(mcpAccountsSignInLive.handler(work))).code,
    "guard_missing"
  );
  mcp.hooked = true;
  mcp.deny = [];
  assert.equal(
    refusalOf(await run(mcpAccountsSignInLive.handler(work))).code,
    "guard_missing"
  );
  assert.ok(!mcp.calls.includes("mcp-client::login::start"));
  assert.ok(Exit.isSuccess(await run(mcpAccountsSignOutLive.handler(work))));
  assert.ok(Exit.isSuccess(await run(mcpAccountsRemoveLive.handler(work))));
});

test("signing out ends the session in mcp-client and says the state after; only for an account connect added", async () => {
  const { mcp, run } = mcpWorld();
  assert.ok(Exit.isSuccess(await run(mcpAccountsAddLive.handler(work))));
  const kept = mcp.servers.get("cloudflare-work");
  assert.ok(kept !== undefined);
  kept.state = "ready";
  const out = await run(mcpAccountsSignOutLive.handler(work));
  assert.ok(Exit.isSuccess(out), String(out));
  assert.deepEqual(out.value, { state: "sign_in_again" });
  // The entry and its approval stay: only the session went.
  assert.ok(mcp.servers.has("cloudflare-work"));
  setUpByHand(mcp, "cloudflare-lab", MCP_URL);
  const hand = await run(
    mcpAccountsSignOutLive.handler({ label: "lab", service: "cloudflare" })
  );
  assert.equal(refusalOf(hand).code, "not_connects");
  assert.equal(mcp.servers.get("cloudflare-lab")?.state, "ready");
  // Signing in again starts mcp-client's sign-in for it.
  const again = await run(mcpAccountsSignInLive.handler(work));
  assert.ok(Exit.isSuccess(again), String(again));
  assert.match(again.value.authorize_url, /server=cloudflare-work$/u);
  // Without the ownership list, a local record alone cannot authorize a sign-in or sign-out.
  mcp.managed = false;
  assert.equal(
    refusalOf(await run(mcpAccountsSignOutLive.handler(work))).code,
    "unsupported"
  );
  assert.equal(
    refusalOf(await run(mcpAccountsSignInLive.handler(work))).code,
    "unsupported"
  );
  assertNothingElse(mcp);
});

test("removing signs out, removes the entry, and forgets the account only once both lists say it is gone", async () => {
  const { mcp, run } = mcpWorld();
  assert.ok(Exit.isSuccess(await run(mcpAccountsAddLive.handler(work))));
  const exit = await run(
    Effect.gen(function* removed() {
      const answer = yield* mcpAccountsRemoveLive.handler(work);
      const record = yield* mcpAccounts.get("cloudflare-work");
      return { answer, record };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value.answer, { removed: true });
  assert.ok(Option.isNone(exit.value.record));
  assert.equal(mcp.servers.size, 0);
  const order = mcp.calls.slice(
    mcp.calls.indexOf("mcp-client::login::sign-out")
  );
  assert.deepEqual(order.slice(0, 2), [
    "mcp-client::login::sign-out",
    "mcp-client::managed::remove",
  ]);
  assertNothingElse(mcp);
});

test.each([
  ["mcp-client::login::sign-out", "down", "sign_out", "removal_incomplete"],
  ["mcp-client::managed::remove", "UNAVAILABLE", "remove", "cant_check"],
  ["mcp-client::managed::remove", "FINGERPRINT_MISMATCH", "remove", "changed"],
  [
    "mcp-client::managed::remove",
    "MANUAL_CONFLICT",
    "remove",
    "set_up_by_hand",
  ],
  ["mcp-client::managed::remove", "NOT_OWNER", "remove", "not_managing"],
  ["mcp-client::managed::remove", "INVALID_ENTRY", "remove", "refused"],
  ["mcp-client::managed::remove", "missing", "remove", "unsupported"],
] as const)(
  "a removal whose %s answers %s stops at %s, keeps the account, and picks up again",
  async (step, how, where, code) => {
    const { mcp, run } = mcpWorld();
    assert.ok(Exit.isSuccess(await run(mcpAccountsAddLive.handler(work))));
    mcp.breaks.set(step, how);
    const refusal = refusalOf(await run(mcpAccountsRemoveLive.handler(work)));
    assert.equal(refusal.code, code);
    assert.equal(refusal.step, where);
    const listed = await run(mcpAccountsListLive.handler({}));
    assert.ok(Exit.isSuccess(listed));
    assert.deepEqual(listed.value.services[0]?.accounts, [
      {
        agents: "nothing",
        by: "connect",
        label: "work",
        removal_incomplete: where,
        server: "cloudflare-work",
        state: "sign_in_again",
      },
    ]);
    mcp.breaks.clear();
    const again = await run(mcpAccountsRemoveLive.handler(work));
    assert.ok(Exit.isSuccess(again), String(again));
    assert.equal(mcp.servers.size, 0);
  }
);

test.each(["add", "sign in again"])(
  "%s clears a previous removal warning only after sign-in starts",
  async (action) => {
    const { mcp, run } = mcpWorld();
    assert.ok(Exit.isSuccess(await run(mcpAccountsAddLive.handler(work))));
    mcp.breaks.set("mcp-client::managed::remove", "UNAVAILABLE");
    assert.equal(
      refusalOf(await run(mcpAccountsRemoveLive.handler(work))).step,
      "remove"
    );
    const resume = () =>
      action === "add"
        ? mcpAccountsAddLive.handler({ ...work, resume: true })
        : mcpAccountsSignInLive.handler(work);
    mcp.breaks.set("mcp-client::login::start", "down");
    assert.ok(Exit.isFailure(await run(resume())));
    const before = await run(mcpAccountsListLive.handler({}));
    assert.ok(Exit.isSuccess(before));
    assert.equal(
      before.value.services[0]?.accounts[0]?.removal_incomplete,
      "remove"
    );
    mcp.breaks.clear();
    assert.ok(Exit.isSuccess(await run(resume())));
    const kept = mcp.servers.get("cloudflare-work");
    assert.ok(kept);
    kept.state = "ready";
    const after = await run(mcpAccountsListLive.handler({}));
    assert.ok(Exit.isSuccess(after));
    const row = after.value.services[0]?.accounts[0];
    assert.equal(row?.state, "connected");
    assert.equal(row?.removal_incomplete, undefined);
  }
);

test("an entry still listed after its removal is a removal not confirmed: the account is kept", async () => {
  const { mcp, run } = mcpWorld();
  assert.ok(Exit.isSuccess(await run(mcpAccountsAddLive.handler(work))));
  mcp.keepOnRemove = true;
  const refusal = refusalOf(await run(mcpAccountsRemoveLive.handler(work)));
  assert.equal(refusal.code, "removal_incomplete");
  assert.equal(refusal.step, "confirm");
  const record = await run(mcpAccounts.get("cloudflare-work"));
  assert.ok(Exit.isSuccess(record));
  assert.ok(Option.isSome(record.value));
  // Once it is gone, trying again only confirms, and forgets it.
  mcp.keepOnRemove = false;
  mcp.servers.delete("cloudflare-work");
  assert.ok(Exit.isSuccess(await run(mcpAccountsRemoveLive.handler(work))));
});

test("an account is removed only while it is the entry connect added, at the address declared now", async () => {
  const world = mcpWorld();
  assert.ok(Exit.isSuccess(await world.run(mcpAccountsAddLive.handler(work))));
  world.declare([
    {
      ...CLOUDFLARE,
      description: {
        ...CLOUDFLARE.description,
        auth: {
          ...CLOUDFLARE.description.auth,
          url: "https://mcp.example.com/v2",
        },
      },
    },
  ]);
  const refusal = refusalOf(
    await world.run(mcpAccountsRemoveLive.handler(work))
  );
  assert.equal(refusal.code, "changed");
  assert.ok(world.mcp.servers.has("cloudflare-work"));
  assert.ok(!world.mcp.calls.includes("mcp-client::login::sign-out"));
  // One set up by hand is never removed, nor one too old a mcp-client can't remove.
  setUpByHand(world.mcp, "cloudflare-lab", MCP_URL);
  const hand = await world.run(
    mcpAccountsRemoveLive.handler({ label: "lab", service: "cloudflare" })
  );
  assert.equal(refusalOf(hand).code, "not_connects");
  assert.ok(world.mcp.servers.has("cloudflare-lab"));
  assertNothingElse(world.mcp);
});

test("a mcp-client too old to keep entries refuses a removal before anything is signed out", async () => {
  const { mcp, run } = mcpWorld();
  assert.ok(Exit.isSuccess(await run(mcpAccountsAddLive.handler(work))));
  mcp.managed = false;
  assert.equal(
    refusalOf(await run(mcpAccountsRemoveLive.handler(work))).code,
    "unsupported"
  );
  assert.equal(
    mcp.calls.filter((id) => id === "mcp-client::login::sign-out").length,
    0
  );
  assert.ok(mcp.servers.has("cloudflare-work"));
});

test("a manual entry replacing an account stays read-only even with a stale local record", async () => {
  const { mcp, run } = mcpWorld();
  assert.ok(Exit.isSuccess(await run(mcpAccountsAddLive.handler(work))));
  setUpByHand(mcp, "cloudflare-work", MCP_URL);
  mcp.calls.length = 0;
  const listed = await run(mcpAccountsListLive.handler({}));
  assert.ok(Exit.isSuccess(listed));
  assert.equal(listed.value.services[0]?.accounts[0]?.by, "conflict");
  assert.equal(
    refusalOf(await run(mcpAccountsSignInLive.handler(work))).code,
    "set_up_by_hand"
  );
  assert.equal(
    refusalOf(await run(mcpAccountsSignOutLive.handler(work))).code,
    "set_up_by_hand"
  );
  assert.equal(
    refusalOf(await run(mcpAccountsRemoveLive.handler(work))).code,
    "set_up_by_hand"
  );
  assert.ok(
    !mcp.calls.some(
      (id) => id.startsWith("mcp-client::login::") || id.endsWith("::remove")
    )
  );
});

test("a changed fingerprint stops every account action before sign-in or sign-out", async () => {
  const { mcp, run } = mcpWorld();
  assert.ok(Exit.isSuccess(await run(mcpAccountsAddLive.handler(work))));
  const kept = mcp.servers.get("cloudflare-work");
  assert.ok(kept);
  mcp.servers.set("cloudflare-work", { ...kept, fingerprint: "changed" });
  mcp.calls.length = 0;
  assert.equal(
    refusalOf(await run(mcpAccountsSignInLive.handler(work))).code,
    "changed"
  );
  assert.equal(
    refusalOf(await run(mcpAccountsSignOutLive.handler(work))).code,
    "changed"
  );
  assert.equal(
    refusalOf(await run(mcpAccountsRemoveLive.handler(work))).code,
    "changed"
  );
  assert.ok(!mcp.calls.some((id) => id.startsWith("mcp-client::login::")));
});
