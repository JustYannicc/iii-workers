// An MCP server whose accounts are mcp-client entries: only whoever runs the engine declares one,
// owned by mcp-client, with no copy and nothing its sign-in may not reach; its row lists the
// accounts connect added beside those set up by hand.
import assert from "node:assert/strict";

import { setUpByHand } from "connect/testing";
import { Effect, Exit } from "effect";
import { CurrentInvocation } from "iii-effect";
import { test } from "vitest";

import { requestLive } from "../src/functions.ts";
import { mcpAccountsListLive } from "../src/mcp-account-rows.ts";
import { mcpAccountsAddLive } from "../src/mcp-accounts.ts";
import { listServicesLive, registerServiceLive } from "../src/services.ts";
import {
  assertNothingElse,
  CLOUDFLARE,
  declarationsOf,
  GLOB,
  MCP_URL,
  mcpWorld,
} from "./mcp-world.ts";

const work = { label: "work", service: "cloudflare" };

/** What a declaration may change of Cloudflare's sign-in. */
interface AuthChange {
  readonly url?: string;
  readonly sign_in_origins?: readonly string[];
  readonly client_metadata_url?: string;
}

/** Cloudflare's declaration under another id, its sign-in changed, with more beside it. */
const declared = (
  id: string,
  auth: AuthChange = {},
  beside: Readonly<{ owner?: string; store_as?: object }> = {}
) => ({
  ...CLOUDFLARE,
  ...beside,
  description: {
    ...CLOUDFLARE.description,
    auth: { ...CLOUDFLARE.description.auth, ...auth },
    id,
  },
});

test("a declaration is taken only as mcp-client's, with public addresses, no copy and explicit scopes for a client document", () => {
  const judged = declarationsOf([
    CLOUDFLARE,
    declared("a", {}, { owner: "slack" }),
    declared("b", {
      client_metadata_url: "https://mcp.example.com/client.json",
    }),
    declared("c", {}, { store_as: { readers: [], secret: "C_TOKEN" } }),
    declared("d", { url: "https://127.0.0.1/mcp" }),
    declared("e", { url: "http://mcp.example.com/mcp" }),
    declared("f", { sign_in_origins: ["https://localhost"] }),
    {
      ...declared("g"),
      deliver_on_allow: { reader: "mcp-client", secret: "G_TOKEN" },
    },
  ]).entries;
  assert.deepEqual(
    judged.map(({ id, reason }) => [id, reason ?? "taken"]),
    [
      ["cloudflare", "taken"],
      ["a", "mcp_client_owner"],
      ["b", "mcp_scopes_invalid"],
      ["c", "store_as_auth"],
      ["d", "address_not_public"],
      ["e", "address_not_public"],
      ["f", "address_not_public"],
      ["g", "store_as_auth"],
    ]
  );
});

test("no worker registers such a service: it is declared, for now", async () => {
  const { run } = mcpWorld({ entries: [] });
  const exit = await run(
    registerServiceLive
      .handler({ ...CLOUDFLARE.description, id: "linear-mcp", name: "Linear" })
      .pipe(
        Effect.provideService(CurrentInvocation, {
          caller: {
            function: undefined,
            invocation: undefined,
            worker: "linear-mcp",
          },
          functionId: "connect::services::register",
          invocationId: "test",
          recognised: Effect.succeed("recognised" as const),
          within: undefined,
        })
      )
  );
  assert.ok(Exit.isFailure(exit));
  assert.match(String(exit.cause), /ServiceRejected/u);
  assert.match(
    String(exit.cause),
    /entries mcp-client keeps for connect: whoever runs the engine declares it/u
  );
});

test("the list says Cloudflare's accounts are added here, as entries of mcp-client", async () => {
  const { mcp, run } = mcpWorld();
  const exit = await run(listServicesLive.handler({}));
  assert.ok(Exit.isSuccess(exit), String(exit));
  const byId = new Map(exit.value.services.map((row) => [row.id, row]));
  assert.equal(byId.get("cloudflare")?.takes, "mcp_client");
  assert.equal(byId.get("cloudflare")?.name, "Cloudflare");
  assert.equal(byId.get("cloudflare")?.declared?.logo, "cloudflare");
  assert.equal(exit.value.services.length, 1);
  assertNothingElse(mcp);
});

test("each account reads plainly; one set up by hand, or hand-made on connect's name, is marked and offers nothing", async () => {
  const { mcp, run } = mcpWorld();
  const added = await run(
    Effect.all([
      mcpAccountsAddLive.handler(work),
      mcpAccountsAddLive.handler({ label: "home", service: "cloudflare" }),
      mcpAccountsAddLive.handler({ label: "ops", service: "cloudflare" }),
    ])
  );
  assert.ok(Exit.isSuccess(added), String(added));
  const set = (server: string, state: string) => {
    const there = mcp.servers.get(server);
    assert.ok(there !== undefined);
    there.state = state;
  };
  set("cloudflare-work", "ready");
  set("cloudflare-home", "auth_failed");
  mcp.conflicts.add("cloudflare-ops");
  setUpByHand(mcp, "cloudflare-lab", MCP_URL, "config_error");
  // Not Cloudflare's: another service's entries are not on its row.
  setUpByHand(mcp, "linear-me", "https://mcp.linear.example.com/mcp");
  const exit = await run(mcpAccountsListLive.handler({}));
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, {
    manual: [],
    manual_status: "ready",
    services: [
      {
        accounts: [
          {
            agents: "nothing",
            by: "connect",
            label: "home",
            server: "cloudflare-home",
            state: "sign_in_again",
          },
          {
            by: "hand",
            label: "lab",
            server: "cloudflare-lab",
            state: "config_error",
          },
          {
            by: "conflict",
            label: "ops",
            server: "cloudflare-ops",
            state: "sign_in_again",
          },
          {
            agents: "nothing",
            by: "connect",
            label: "work",
            server: "cloudflare-work",
            state: "connected",
          },
        ],
        guard: "ready",
        guard_glob: GLOB,
        mcp_client: "ready",
        service: "cloudflare",
      },
    ],
  });
  assertNothingElse(mcp);
});

test("the row waits for the guard, can't check a stopped mcp-client, and says one too old", async () => {
  const { mcp, run } = mcpWorld({ deny: [] });
  const read = async () => {
    const exit = await run(mcpAccountsListLive.handler({}));
    assert.ok(Exit.isSuccess(exit), String(exit));
    const [row] = exit.value.services;
    assert.ok(row !== undefined);
    return row;
  };
  const missing = await read();
  assert.equal(missing.guard, "missing");
  mcp.deny = [GLOB];
  mcp.hooked = false;
  const inactive = await read();
  assert.equal(inactive.guard, "missing");
  mcp.hooked = true;
  const ready = await read();
  assert.equal(ready.guard, "ready");
  mcp.breaks.set("agent-guard::status", "down");
  const unknown = await read();
  assert.equal(unknown.guard, "unknown");
  mcp.breaks.clear();
  mcp.managed = false;
  const old = await read();
  assert.equal(old.mcp_client, "unsupported");
  mcp.running = false;
  const stopped = await read();
  assert.equal(stopped.mcp_client, "cant_check");
  mcp.running = true;
  mcp.managed = true;
  mcp.breaks.set("mcp-client::managed::list", "UNAVAILABLE");
  const unavailable = await read();
  assert.equal(unavailable.mcp_client, "cant_check");
});

/** The same said of both accounts of the test below. */
const both = (said: string | undefined) => [
  ["home", said],
  ["work", said],
];

test("each account says what agents can do with it, and nothing where the guard or mcp-client does not say", async () => {
  const { mcp, run } = mcpWorld();
  const added = await run(
    Effect.all([
      mcpAccountsAddLive.handler(work),
      mcpAccountsAddLive.handler({ label: "home", service: "cloudflare" }),
    ])
  );
  assert.ok(Exit.isSuccess(added), String(added));
  const agents = async () => {
    const exit = await run(mcpAccountsListLive.handler({}));
    assert.ok(Exit.isSuccess(exit), String(exit));
    return exit.value.services[0]?.accounts.map((row) => [
      row.label,
      row.agents,
    ]);
  };
  assert.deepEqual(await agents(), both("nothing"));
  mcp.deny = [];
  assert.deepEqual(await agents(), both("depends"));
  mcp.guardMode = "default_deny";
  mcp.readOnlyOnly = ["mcp::*"];
  assert.deepEqual(await agents(), both("opened"));
  mcp.deny = ["mcp::cloudflare-work::*"];
  assert.deepEqual(await agents(), [
    ["home", "opened"],
    ["work", "nothing"],
  ]);
  mcp.hooked = false;
  assert.deepEqual(await agents(), both(undefined));
  mcp.hooked = true;
  mcp.breaks.set("agent-guard::status", "down");
  assert.deepEqual(await agents(), both(undefined));
  mcp.breaks.clear();
  mcp.running = false;
  assert.deepEqual(await agents(), both(undefined));
});

test("the states mcp-client has are each said plainly", async () => {
  const { mcp, run } = mcpWorld();
  const states = [
    ["ready", "connected"],
    ["needs_login", "sign_in_again"],
    ["auth_failed", "sign_in_again"],
    ["unapproved", "unapproved"],
    ["config_error", "config_error"],
    ["unavailable", "unavailable"],
    ["connecting", "connecting"],
    ["disabled", "disabled"],
    ["something_new", "unknown"],
  ] as const;
  for (const [index, [state]] of states.entries()) {
    setUpByHand(mcp, `cloudflare-s${index}`, MCP_URL, state);
  }
  const exit = await run(mcpAccountsListLive.handler({}));
  assert.ok(Exit.isSuccess(exit), String(exit));
  const [row] = exit.value.services;
  assert.deepEqual(
    row?.accounts.map(({ label, server, state }) => [label, server, state]),
    states.map(([, plain], index) => [
      `s${index}`,
      `cloudflare-s${index}`,
      plain,
    ])
  );
});

test("a declared MCP account cannot be used for a Connect HTTP request", async () => {
  const { mcp, run } = mcpWorld();
  const result = await run(
    Effect.flip(
      requestLive.handler({ service: "cloudflare", method: "GET", path: "/x" })
    )
  );
  assert.ok(Exit.isSuccess(result));
  assert.match(result.value.message, /call its tools through mcp-client/u);
  assertNothingElse(mcp);
});

test("an absent optional client adds no prompt, but a failed inventory is not an empty list", async () => {
  const { run, mcp } = mcpWorld({ entries: [] });
  mcp.running = false;
  const absent = await run(mcpAccountsListLive.handler({}));
  assert.ok(Exit.isSuccess(absent));
  assert.deepEqual(absent.value, {
    manual: [],
    manual_status: "ready",
    services: [],
  });
  mcp.running = true;
  mcp.breaks.set("mcp-client::servers::list", "down");
  const failed = await run(mcpAccountsListLive.handler({}));
  assert.ok(Exit.isSuccess(failed));
  assert.deepEqual(failed.value, {
    manual: [],
    manual_status: "cant_check",
    services: [],
  });
});
