import assert from "node:assert/strict";

import { setUpByHand } from "connect/testing";
import { Effect, Exit } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { fakeConsole } from "iii-effect-ui/testing";
import { onTestFinished, test } from "vitest";

import { mcpAccountsListLive } from "../src/mcp-account-rows.ts";
import {
  mcpAccountsAddLive,
  mcpAccountsRemoveLive,
} from "../src/mcp-accounts.ts";
import { listServicesLive } from "../src/services.ts";
import { mcpUnder } from "../ui/src/mcp-accounts.ts";
import type { McpRow, McpServiceShown } from "../ui/src/mcp-accounts.ts";
import { catalogue } from "../ui/src/service-list.ts";
import { mcpAccountRows, snapshot } from "../ui/src/state.ts";
import { suitesOf, signInsOf } from "../ui/src/suites.ts";
import { countsOf, servicesLine, tabsOf } from "../ui/src/tally.ts";
import { CLOUDFLARE, MCP_URL, mcpWorld } from "./mcp-world.ts";
import { service } from "./service-answers.ts";

const work = { label: "work", service: "cloudflare" };

// Pass both handler answers through the console decoders before grouping services.
const pageRows = async (run: ReturnType<typeof mcpWorld>["run"]) => {
  const services = await run(listServicesLive.handler({}));
  const accounts = await run(mcpAccountsListLive.handler({}));
  assert.ok(Exit.isSuccess(services) && Exit.isSuccess(accounts));
  const client = fakeConsole((id) => {
    switch (id) {
      case "connect::services::list": {
        return services.value;
      }
      case "connect::mcp-accounts::list": {
        return accounts.value;
      }
      case "connect::clients::list": {
        return { clients: [] };
      }
      case "connect::accounts::list": {
        return { accounts: [] };
      }
      default: {
        throw new Error(`Unexpected call to ${id}`);
      }
    }
  });
  const registry = client.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  const [data, managed] = await Effect.runPromise(
    Effect.all([
      AtomRegistry.getResult(registry, snapshot),
      AtomRegistry.getResult(registry, mcpAccountRows),
    ])
  );
  assert.equal(data.services[0]?.takes, "mcp_client");
  assert.equal(data.unavailable, undefined);
  const { rows } = catalogue(
    data,
    [],
    [],
    undefined,
    undefined,
    managed.services
  );
  return { offered: data.services, rows };
};

const reason = "Waiting for setup.";
const waiting = {
  ...CLOUDFLARE,
  description: {
    ...CLOUDFLARE.description,
    connecting: { not_yet: reason },
  },
};

test("unfinished removal still needs attention when sign-in stops", async () => {
  const { declare, mcp, run } = mcpWorld();
  assert.ok(Exit.isSuccess(await run(mcpAccountsAddLive.handler(work))));
  setUpByHand(mcp, "cloudflare-home", MCP_URL);
  mcp.breaks.set("mcp-client::login::sign-out", "down");
  assert.ok(Exit.isFailure(await run(mcpAccountsRemoveLive.handler(work))));
  mcp.breaks.clear();
  declare([waiting]);
  const { rows } = await pageRows(run);
  const tabs = tabsOf(rows);
  assert.deepEqual(countsOf(tabs), {
    all: 1,
    attention: 1,
    connected: 1,
    available: 0,
  });
  const entry = tabs.attention[0]?.mcp[0];
  assert.equal(entry?.notYet, reason);
  assert.equal(
    entry?.row?.accounts.find(({ label }) => label === "work")
      ?.removal_incomplete,
    "sign_out"
  );
  assert.ok(Exit.isSuccess(await run(mcpAccountsRemoveLive.handler(work))));
  const after = await pageRows(run);
  assert.equal(tabsOf(after.rows).attention.length, 0);
});

test("a managed service that cannot start shows the declared reason only under All", async () => {
  const { run } = mcpWorld({ entries: [waiting] });
  const { rows } = await pageRows(run);
  assert.equal(rows[0]?.mcp[0]?.notYet, reason);
  assert.deepEqual(countsOf(tabsOf(rows)), {
    all: 1,
    attention: 0,
    connected: 0,
    available: 0,
  });
});

/** The tabs a service with this row is under, beside All. */
const under = (row: Partial<McpRow> | undefined) =>
  (["attention", "available", "connected"] as const).filter(
    (tab) =>
      mcpUnder(
        [
          {
            id: "cloudflare",
            name: "Cloudflare",
            row: row && {
              accounts: [],
              guard: "ready",
              guard_glob: "mcp::cloudflare-*::*",
              mcp_client: "ready",
              service: "cloudflare",
              ...row,
            },
          },
        ],
        tab
      ).length > 0
  );

test("an MCP service without an account needs nobody, even where it can't be connected; one with an account does", () => {
  const main = {
    by: "connect",
    label: "main",
    proof: "proved",
    proved_at: "2026-01-01T00:00:00.000Z",
    server: "cloudflare-main",
    state: "connected",
  } as const;
  assert.deepEqual(under({}), ["available"]);
  assert.deepEqual(under(undefined), []);
  assert.deepEqual(under({ mcp_client: "unsupported" }), []);
  assert.deepEqual(under({ mcp_client: "not_managing" }), []);
  assert.deepEqual(under({ guard: "missing" }), []);
  assert.deepEqual(under({ accounts: [main], guard: "missing" }), [
    "attention",
    "connected",
  ]);
  // Not answering just now is nothing for the person to do.
  assert.deepEqual(under({ accounts: [main], guard: "unknown" }), [
    "connected",
  ]);
  // While mcp-client is silent, connect knows no account's state (mcp-account-rows.ts).
  const silent = { ...main, state: "unknown" } as const;
  assert.deepEqual(
    under({ accounts: [silent], guard: "unknown", mcp_client: "cant_check" }),
    []
  );
  for (const wrong of [
    { by: "conflict" },
    { removal_incomplete: "remove" },
  ] as const) {
    assert.deepEqual(
      under({ accounts: [{ ...silent, ...wrong }], mcp_client: "cant_check" }),
      ["attention"]
    );
  }
});

test("an MCP account being checked, or not reached just now, needs nobody; a broken one beside it does", () => {
  const main = {
    by: "connect",
    label: "main",
    server: "cloudflare-main",
  } as const;
  for (const state of ["connecting", "unavailable", "unknown"] as const) {
    assert.deepEqual(under({ accounts: [{ ...main, state }] }), [], state);
    assert.deepEqual(
      under({
        accounts: [{ ...main, removal_incomplete: "remove", state }],
      }),
      ["attention"],
      state
    );
  }
  assert.deepEqual(under({ accounts: [{ ...main, state: "sign_in_again" }] }), [
    "attention",
  ]);
});

test("a blocked web sign-in keeps its exit route beside an available MCP service", () => {
  const block = {
    exit: {
      app: {
        name: "Exits",
        page: { id: "exits", section: "routes" },
        settings: () => "#/configuration/workers/exits",
      },
      route: "office",
    },
    message: "The exit route is offline.",
  };
  const { rows } = catalogue(
    {
      accounts: [],
      clients: [],
      services: [
        service("example", "Example", "web"),
        service("cloudflare", "Cloudflare", "mcp_client"),
      ],
    },
    [],
    [],
    undefined,
    new Map([["example", block]]),
    [
      {
        accounts: [],
        guard: "ready",
        guard_glob: "mcp::cloudflare-*::*",
        mcp_client: "ready",
        service: "cloudflare",
      },
    ]
  );
  const tabs = tabsOf(rows);
  assert.deepEqual(
    rows.map((row) => row.name),
    ["Cloudflare", "Example"]
  );
  assert.deepEqual(rows[1]?.suites[0]?.cannotStart, block);
  assert.deepEqual(
    tabs.available.flatMap((row) => row.mcp.map((entry) => entry.id)),
    ["cloudflare"]
  );
});

test("the Services tabs count one Cloudflare row with multiple accounts and no key form", async () => {
  const { mcp, run } = mcpWorld();
  assert.ok(Exit.isSuccess(await run(mcpAccountsAddLive.handler(work))));
  setUpByHand(mcp, "cloudflare-home", MCP_URL);
  const { offered, rows } = await pageRows(run);
  const tabs = tabsOf(rows);
  assert.deepEqual(signInsOf(offered, []), []);
  const suites = suitesOf(offered, []);
  assert.deepEqual(suites, []);
  assert.deepEqual(countsOf(tabs), {
    all: 1,
    attention: 1,
    connected: 1,
    available: 0,
  });
  assert.equal(
    servicesLine(countsOf(tabs)),
    "1 of 1 connected, 1 needs attention."
  );
  assert.equal(tabs.all[0]?.mcp[0]?.logo, "cloudflare");
  assert.deepEqual(
    rows[0]?.mcp[0]?.row?.accounts.map(({ label }) => label),
    ["home", "work"]
  );
});

test("another worker's connected server is only under Connected while that worker signs it in again", () => {
  const manual: NonNullable<McpServiceShown["manual"]> = {
    actions: [],
    approved: true,
    auth: "oauth",
    owner: "another_worker",
    pending: true,
    revision: "a".repeat(64),
    server: "notes-theirs",
    state: "connected",
  };
  const tabsWith = (account: typeof manual) =>
    (["attention", "available", "connected"] as const).filter(
      (tab) =>
        mcpUnder([{ id: "manual/x", manual: account, name: "x" }], tab).length >
        0
    );
  assert.deepEqual(tabsWith(manual), ["connected"]);
  assert.deepEqual(tabsWith({ ...manual, state: "sign_in_again" }), [
    "attention",
  ]);
});
