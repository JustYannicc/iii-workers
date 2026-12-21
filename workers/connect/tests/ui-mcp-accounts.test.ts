import assert from "node:assert/strict";

import { setUpByHand } from "connect/testing";
import { Effect, Exit } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { fakeConsole } from "iii-effect-ui/testing";
import { onTestFinished, test } from "vitest";

import { mcpAccountsListLive } from "../src/mcp-account-rows.ts";
import { mcpAccountsAddLive } from "../src/mcp-accounts.ts";
import { listServicesLive } from "../src/services.ts";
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

test("a managed service that cannot start shows the declared reason only under All", async () => {
  const reason = "Waiting for setup.";
  const { run } = mcpWorld({
    entries: [
      {
        ...CLOUDFLARE,
        description: {
          ...CLOUDFLARE.description,
          connecting: { not_yet: reason },
        },
      },
    ],
  });
  const { rows } = await pageRows(run);
  assert.equal(rows[0]?.mcp[0]?.notYet, reason);
  assert.deepEqual(countsOf(tabsOf(rows)), {
    all: 1,
    attention: 0,
    connected: 0,
    available: 0,
  });
});

test("a blocked web sign-in keeps its exit route beside an available MCP service", () => {
  const block = {
    exit: { configuration: "tailscale", route: "office" },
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
  // A refused registration needs attention without adding a second connectable service.
  assert.equal(
    servicesLine(countsOf(tabs, 1)),
    "1 of 1 connected, 2 need attention."
  );
  assert.equal(tabs.all[0]?.mcp[0]?.logo, "cloudflare");
  assert.deepEqual(
    rows[0]?.mcp[0]?.row?.accounts.map(({ label }) => label),
    ["home", "work"]
  );
});
