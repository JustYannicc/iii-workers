// Adding an MCP server's account: connect asks mcp-client to keep the entry <service>-<label> for
// it, approves exactly that entry by its name and the fingerprint mcp-client checked, once
// agent-guard denies agents its tools, and answers the sign-in's address. Every step can stop and
// be tried again without putting or approving a changed entry. Nothing here touches a secret,
// configuration or an MCP tool.
import assert from "node:assert/strict";

import { fingerprintOf, setUpByHand } from "connect/testing";
import { Effect, Exit, Option } from "effect";
import { call } from "iii-effect";
import { stateSet } from "iii-effect/state";
import { test } from "vitest";

import { mcpAccounts } from "../src/mcp-account-records.ts";
import { mcpAccountsAddLive } from "../src/mcp-accounts.ts";
import {
  assertNothingElse,
  CLOUDFLARE,
  GLOB,
  MCP_URL,
  mcpWorld,
  refusalOf,
} from "./mcp-world.ts";

const ENTRY = {
  auth: { type: "oauth" as const },
  type: "http" as const,
  url: MCP_URL,
};
const PRINT = fingerprintOf(ENTRY);

const add = (label: string) =>
  mcpAccountsAddLive.handler({ label, service: "cloudflare" });
/** An add the page says goes on with an account its list shows. */
const resume = (label: string) =>
  mcpAccountsAddLive.handler({ label, resume: true, service: "cloudflare" });

test("an account is put, approved by name and its checked fingerprint, and its sign-in's address answered", async () => {
  const { mcp, run } = mcpWorld();
  const exit = await run(
    Effect.gen(function* added() {
      const answer = yield* add("work");
      const record = yield* mcpAccounts.get("cloudflare-work");
      return { answer, record };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { answer, record } = exit.value;
  assert.deepEqual(answer, {
    attempt: answer.attempt,
    authorize_url:
      "https://mcp.cloudflare.com/authorize?server=cloudflare-work",
    label: "work",
  });
  // Exactly the entry connect builds, kept for connect, approved at the fingerprint validate gave.
  const kept = mcp.servers.get("cloudflare-work");
  assert.deepEqual(kept?.entry, ENTRY);
  assert.equal(kept?.managedBy, "connect");
  assert.deepEqual(mcp.approvals, [`cloudflare-work ${PRINT}`]);
  assert.ok(Option.isSome(record));
  assert.equal(record.value.fingerprint, PRINT);
  assert.equal(record.value.url, MCP_URL);
  assert.equal(record.value.label, "work");
  // The order: what is there, check the entry, the guard, put, check it is still kept, approve,
  // then the sign-in, and since when the entry is as it is.
  assert.deepEqual(
    mcp.calls.filter((id) => !id.startsWith("engine::")),
    [
      "mcp-client::servers::list",
      "mcp-client::managed::list",
      "mcp-client::config::validate",
      "agent-guard::status",
      "mcp-client::managed::put",
      "mcp-client::managed::list",
      "mcp-client::servers::approve",
      "mcp-client::login::start",
      "mcp-client::servers::list",
    ]
  );
  assertNothingElse(mcp);
});

test("an inactive guard cannot authorize an account even with the exact deny rule", async () => {
  const { mcp, run } = mcpWorld();
  mcp.hooked = false;
  assert.equal(refusalOf(await run(add("work"))).code, "guard_missing");
  assert.ok(!mcp.calls.includes("mcp-client::managed::put"));
  assert.deepEqual(mcp.approvals, []);
});

test("without the guard's deny entry nothing is put or approved, and the refusal names the glob", async () => {
  const { mcp, run } = mcpWorld({ deny: ["mcp::*::delete_*"] });
  const refusal = refusalOf(await run(add("work")));
  assert.equal(refusal.code, "guard_missing");
  assert.equal(refusal.guard_glob, GLOB);
  assert.equal(mcp.servers.size, 0);
  assert.deepEqual(mcp.approvals, []);
  assert.ok(!mcp.calls.includes("mcp-client::managed::put"));
  assertNothingElse(mcp);
});

test("without the deny entry an account is added only on a guard that refuses what nobody named and holds MCP tools to their mark", async () => {
  const { mcp, run } = mcpWorld({ deny: [] });
  mcp.readOnlyOnly = ["mcp::*"];
  assert.equal(refusalOf(await run(add("work"))).code, "guard_missing");
  assert.deepEqual(mcp.approvals, []);
  mcp.guardMode = "default_deny";
  const added = await run(add("work"));
  assert.ok(Exit.isSuccess(added), String(added));
  assert.equal(mcp.approvals.length, 1);
});

test("a label is lowercase letters, digits and dashes, and fits mcp-client's 24 characters", async () => {
  const { mcp, run } = mcpWorld();
  const labels = ["Work", "-work", "work_two", "", "a-label-much-too-long"];
  const exit = await run(
    Effect.all(labels.map((label) => Effect.flip(add(label))))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(
    exit.value.map((refusal) =>
      refusal._tag === "McpAccountRefused" ? refusal.code : refusal._tag
    ),
    labels.map(() => "label_invalid")
  );
  assert.equal(mcp.servers.size, 0);
});

test("a label may not make another service's id, begin like its entries, or take a hand-made entry", async () => {
  const { mcp, run } = mcpWorld();
  setUpByHand(mcp, "cloudflare-home", MCP_URL);
  const other = mcpWorld({
    entries: [
      CLOUDFLARE,
      {
        ...CLOUDFLARE,
        description: { ...CLOUDFLARE.description, id: "cloudflare-team" },
      },
    ],
  });
  assert.equal(refusalOf(await other.run(add("team"))).code, "label_taken");
  assert.equal(refusalOf(await other.run(add("team-two"))).code, "label_taken");
  assert.equal(refusalOf(await run(add("home"))).code, "set_up_by_hand");
  assert.equal(mcp.servers.get("cloudflare-home")?.managedBy, undefined);
  assert.deepEqual(mcp.approvals, []);
  assertNothingElse(mcp);
});

test("an account connect added that is connected already is taken", async () => {
  const { mcp, run } = mcpWorld();
  assert.ok(Exit.isSuccess(await run(add("work"))));
  const kept = mcp.servers.get("cloudflare-work");
  assert.ok(kept !== undefined);
  kept.state = "ready";
  assert.equal(refusalOf(await run(add("work"))).code, "label_taken");
  assert.equal(mcp.approvals.length, 1);
});

test("an entry that changed after it was put is never approved", async () => {
  const { mcp, run } = mcpWorld();
  // A hand-made entry takes the name between put and approve.
  mcp.onPut = (server) => {
    mcp.conflicts.add(server);
  };
  assert.equal(refusalOf(await run(add("work"))).code, "set_up_by_hand");
  assert.deepEqual(mcp.approvals, []);
  // Or mcp-client keeps another fingerprint under it.
  const other = mcpWorld();
  other.mcp.onPut = (server) => {
    const there = other.mcp.servers.get(server);
    assert.ok(there !== undefined);
    other.mcp.servers.set(server, { ...there, fingerprint: "another" });
  };
  assert.equal(refusalOf(await other.run(add("work"))).code, "changed");
  assert.deepEqual(other.mcp.approvals, []);
});

test.each([
  ["MANUAL_CONFLICT", "set_up_by_hand"],
  ["FINGERPRINT_MISMATCH", "changed"],
  ["NOT_OWNER", "not_managing"],
  ["INVALID_ENTRY", "refused"],
  ["UNAVAILABLE", "cant_check"],
  ["undecodable", "refused"],
  ["down", "cant_check"],
  ["missing", "unsupported"],
] as const)(
  "mcp-client answering put with %s refuses as %s, approving and keeping nothing",
  async (code, why) => {
    const { mcp, run } = mcpWorld();
    mcp.breaks.set("mcp-client::managed::put", code);
    const refusal = refusalOf(await run(add("work")));
    assert.equal(refusal.code, why);
    assert.deepEqual(mcp.approvals, []);
    assert.ok(!mcp.calls.includes("mcp-client::login::start"));
    const record = await run(mcpAccounts.get("cloudflare-work"));
    assert.ok(Exit.isSuccess(record));
    assert.ok(Option.isNone(record.value));
  }
);

test("a mcp-client too old to keep entries for connect is said so, and nothing is put", async () => {
  const { mcp, run } = mcpWorld();
  mcp.managed = false;
  assert.equal(refusalOf(await run(add("work"))).code, "unsupported");
  assert.equal(mcp.servers.size, 0);
  // Stopped is another thing: it can't be checked.
  mcp.running = false;
  assert.equal(refusalOf(await run(add("work"))).code, "cant_check");
});

test.each([
  "mcp-client::config::validate",
  "agent-guard::status",
  "mcp-client::managed::put",
  "mcp-client::servers::approve",
  "mcp-client::login::start",
])(
  "an add stopped at %s picks up when it is resumed, never putting twice or approving another entry",
  async (step) => {
    const { mcp, run } = mcpWorld();
    mcp.breaks.set(step, "down");
    assert.ok(Exit.isFailure(await run(add("work"))));
    mcp.breaks.clear();
    const again = await run(resume("work"));
    assert.ok(Exit.isSuccess(again), String(again));
    assert.equal(mcp.servers.size, 1);
    assert.equal(mcp.servers.get("cloudflare-work")?.fingerprint, PRINT);
    assert.ok(mcp.approvals.length > 0);
    for (const approval of mcp.approvals) {
      assert.equal(approval, `cloudflare-work ${PRINT}`);
    }
    assert.equal(
      mcp.calls.filter((id) => id === "mcp-client::managed::put").length,
      step === "mcp-client::config::validate" || step === "agent-guard::status"
        ? 1
        : 2
    );
    assertNothingElse(mcp);
  }
);

test("a retry after the server's address changed is refused: the record is for the old entry", async () => {
  const world = mcpWorld();
  world.mcp.breaks.set("mcp-client::servers::approve", "down");
  assert.ok(Exit.isFailure(await world.run(add("work"))));
  world.mcp.breaks.clear();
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
  assert.equal(refusalOf(await world.run(resume("work"))).code, "changed");
  assert.deepEqual(world.mcp.approvals, []);
});

test("a sign-in address outside the server's declared origins is not handed to the page", async () => {
  const { mcp, run } = mcpWorld({
    entries: [
      {
        ...CLOUDFLARE,
        description: {
          ...CLOUDFLARE.description,
          auth: {
            ...CLOUDFLARE.description.auth,
            sign_in_origins: ["https://dash.example.com"],
          },
        },
      },
    ],
  });
  mcp.authorizeOrigin = "https://elsewhere.example.net";
  assert.equal(refusalOf(await run(add("work"))).code, "sign_in_unavailable");
  // A declared sign-in origin is fine.
  mcp.authorizeOrigin = "https://dash.example.com";
  const exit = await run(resume("work"));
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.match(exit.value.authorize_url, /^https:\/\/dash\.example\.com\//u);
});

test("a service that is not one of these is refused", async () => {
  const { run } = mcpWorld({
    entries: [
      {
        ...CLOUDFLARE,
        description: {
          ...CLOUDFLARE.description,
          id: "fixed",
          auth: { type: "mcp", server: "fixed-main" },
        },
      },
    ],
  });
  const exit = await run(
    mcpAccountsAddLive.handler({ label: "work", service: "fixed" })
  );
  assert.equal(refusalOf(exit).code, "not_mcp_client");
});

test("the whole server name can be 24 characters, including the prefix", async () => {
  const { run } = mcpWorld();
  assert.ok(Exit.isSuccess(await run(add("a".repeat(13)))));
  assert.equal(refusalOf(await run(add("a".repeat(14)))).code, "label_invalid");
});

test("a new add never lands on an account that is there already, signed in or not", async () => {
  const { mcp, run } = mcpWorld();
  assert.ok(Exit.isSuccess(await run(add("main"))));
  mcp.calls.length = 0;
  // Another page, whose list is from before: its sign-in is under way.
  assert.equal(refusalOf(await run(add("main"))).code, "label_taken");
  // One whose entry went, while connect still keeps the account.
  mcp.servers.delete("cloudflare-main");
  assert.equal(refusalOf(await run(add("main"))).code, "label_taken");
  assert.ok(!mcp.calls.includes("mcp-client::managed::put"));
  assert.ok(!mcp.calls.includes("mcp-client::login::start"));
  assert.ok(Exit.isSuccess(await run(resume("main"))));
  assert.equal(mcp.servers.size, 1);
});

test("of two new adds of one label at the same time, one goes through", async () => {
  const { mcp, run } = mcpWorld();
  const exit = await run(
    Effect.all([Effect.exit(add("main")), Effect.exit(add("main"))], {
      concurrency: "unbounded",
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const [first, second] = exit.value;
  assert.equal([first, second].filter(Exit.isSuccess).length, 1);
  assert.equal(
    refusalOf(Exit.isSuccess(first) ? second : first).code,
    "label_taken"
  );
  assert.equal(
    mcp.calls.filter((id) => id === "mcp-client::login::start").length,
    1
  );
});

test("a label whose record cannot be read is taken, not free", async () => {
  const { mcp, run } = mcpWorld();
  const kept = await run(
    call(stateSet, {
      key: "cloudflare-main",
      scope: "connect.mcp-accounts",
      value: { from: "another version" },
    })
  );
  assert.ok(Exit.isSuccess(kept), String(kept));
  assert.equal(refusalOf(await run(add("main"))).code, "label_taken");
  assert.equal(refusalOf(await run(resume("main"))).code, "cant_check");
  assert.equal(mcp.servers.size, 0);
});
