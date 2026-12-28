// Who may call the page's functions of a managed Gateway, on its real connection to an engine:
// the console's tabs, which are in a namespace of their own, and nobody else there.
import assert from "node:assert/strict";

import { Effect, Layer, Struct } from "effect";
import { layer, serve } from "iii-effect";
import { test } from "vitest";

import { startup } from "../src/managed/transport.ts";
import { workerOptions } from "../src/managed/worker-options.ts";
import { managedFunctions } from "../src/served.ts";
import { poolEngine } from "./pool-engine.ts";
import type { Connection, PageInput } from "./pool-engine.ts";
import { configured } from "./team-world.ts";

const host = {
  check: () => true,
  effectiveUid: () => 120,
  gid: () => 122,
  uid: () => 120,
};
const managed = {
  GATEWAY_MANAGED_LOCAL_UID: "120",
  GATEWAY_MANAGED_PEER_GID: "122",
  GATEWAY_MANAGED_PEER_UID: "121",
  GATEWAY_MANAGED_SOCKET: "/run/example/worker.sock",
  GATEWAY_MODE: "managed",
};
const optionsFor = (env: NodeJS.ProcessEnv) =>
  workerOptions(startup(env, host));
const withConsole = optionsFor({ ...managed, GATEWAY_MANAGED_CONSOLE: "1" });
const withoutConsole = optionsFor(managed);

const tab = { id: "c-tab", name: "browser:7f3a", namespace: "console" };
const strangers = {
  "a page of a third namespace": {
    id: "c-third",
    name: "browser:9b21",
    namespace: "elsewhere",
  },
  "a worker of the console's namespace": {
    id: "c-ade",
    name: "ade",
    namespace: "console",
    pid: 7,
  },
  "a worker named gateway in the console's namespace": {
    id: "c-same-name",
    name: "gateway",
    namespace: "console",
    pid: 8,
  },
  "another worker of the pool": {
    id: "c-ledger",
    name: "ledger",
    namespace: "default",
    pid: 9,
  },
};

const inputs = new Map<string, PageInput>([
  ["gateway::team::forecast", { teamSizes: [8] }],
  ["gateway::team::usage", { days: 7 }],
]);
const page = managedFunctions().map(({ spec }) => spec);

/** Which of the page's functions refuse `caller`, all asked at once and twice. */
const asked = async (
  options: ReturnType<typeof workerOptions>,
  caller: Pick<Connection, "id" | "name">
) => {
  const engine = await poolEngine([tab, ...Object.values(strangers)]);
  const gateway = serve(...managedFunctions()).pipe(
    Layer.provide(configured),
    Layer.provide(
      layer({
        ...options,
        description: "Gateway.",
        name: "gateway",
        shutdownGrace: 0,
        telemetry: false,
        url: engine.url,
        version: "0.0.1",
      })
    )
  );
  const once = async () =>
    await Promise.all(
      page.map(async ({ id }) => ({
        id,
        refused: await engine.refuses(caller, id, inputs.get(id) ?? {}),
      }))
    );
  try {
    const answers = await Effect.runPromise(
      Effect.scoped(
        Effect.andThen(
          Layer.build(gateway),
          Effect.promise(async () => [...(await once()), ...(await once())])
        )
      )
    );
    assert.equal(answers.length, page.length * 2);
    return {
      refused: answers.filter(({ refused }) => refused).map(({ id }) => id),
      sources: engine.sources.size,
    };
  } finally {
    await engine.close();
  }
};
const everything = [...page, ...page].map(({ id }) => id);

test("a tab of the console gets every function of its page, at every call", async () => {
  // Each panel goes on to ask its own source in the pool; the mode needs none.
  assert.deepEqual(await asked(withConsole, tab), {
    refused: [],
    sources: page.length - 1,
  });
});

for (const [who, stranger] of Object.entries(strangers)) {
  test(`${who} is refused by every function of the page`, async () => {
    assert.deepEqual(await asked(withConsole, stranger), {
      refused: everything,
      sources: 0,
    });
  });
}

test("a tab's name on a connection the engine does not have there is refused", async () => {
  assert.deepEqual(await asked(withConsole, { ...tab, id: "c-other" }), {
    refused: everything,
    sources: 0,
  });
});

test("without the console the same tab is refused", async () => {
  assert.deepEqual(await asked(withoutConsole, tab), {
    refused: everything,
    sources: 0,
  });
});

test("only a managed gateway started for a console takes its pages", () => {
  assert.equal(withConsole.pagesFrom, "console");
  assert.deepEqual(Struct.omit(withoutConsole, ["connections"]), {
    shutdownGrace: 0,
  });
  for (const env of [{}, { GATEWAY_MODE: "personal" }]) {
    assert.deepEqual(optionsFor(env), {});
  }
});

test("a tab may call the team panels and the mode, and a managed gateway serves nothing else", () => {
  // managed-console.test.ts holds the panels to the ones the console's port lets through.
  assert.deepEqual(
    page.map(({ id }) => id).filter((id) => !id.startsWith("gateway::team::")),
    ["gateway::pool::mode"]
  );
  assert.ok(page.every(({ callers }) => callers === "app"));
});
