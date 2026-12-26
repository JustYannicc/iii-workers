import assert from "node:assert/strict";

import { functions } from "agent-guard/contracts";
import { Effect, Layer } from "effect";
import { implement, serve, testLayer } from "iii-effect";
import { test } from "vitest";
import { siteHosts } from "web-sessions/contracts";

import { accounts } from "../src/accounts.ts";
import { lookup } from "../src/catalog.ts";
import {
  installed,
  refresh as refreshWithSettings,
  services,
} from "../src/refresh.ts";
import { settings } from "../src/settings.ts";

const refresh = refreshWithSettings.pipe(
  Effect.provide(settings.of({ extra_sites: [] }))
);

const row = {
  function_id: "example::list",
  worker: "example",
  namespace: "default",
  says_it_reads: true,
  description: "List items at https://shop.example.org",
  standing: "reads",
  decided_by: "definition",
} as const;
const registered = { function_id: row.function_id, worker_name: row.worker };
const engine = (loaded: boolean, hidden: boolean) =>
  serve(
    implement(functions, () =>
      Effect.succeed({
        mode: "default_deny" as const,
        registry_loaded: loaded,
        functions: [row, { ...row, function_id: "example::internal" }],
      })
    ),
    implement(installed, ({ include_internal }) =>
      Effect.succeed({
        functions: include_internal ? [] : [{ ...registered, private: hidden }],
      })
    )
  );
const connect = serve(
  implement(services, () =>
    Effect.succeed({
      services: [
        {
          id: "example",
          owner: "example",
          accounts: ["example"],
          vendor_sites: ["store.example.org", "shared.example.org/store"],
          vendor_reads: [row.function_id],
        },
      ],
    })
  )
);
const proved = {
  account: "example",
  default: true,
  service: "suite",
  services: ["example"],
  status: "connected",
  proof: "proved",
} as const;
const holds = (account: (typeof accounts.output.Type.accounts)[number]) =>
  serve(
    implement(accounts, ({ delivery }) => {
      assert.equal(delivery, false);
      return Effect.succeed({ accounts: [account] });
    })
  );
const worker = testLayer({ name: "browser-hints" });
test("only public functions survive without optional site sources", async () => {
  const index = await Effect.runPromise(
    refresh.pipe(
      Effect.provide(engine(true, false).pipe(Layer.provideMerge(worker)))
    )
  );
  assert.equal(index.get("shop.example.org")?.functions.length, 1);
});
test.each([
  [false, false],
  [true, true],
])(
  "no suggestions for unloaded guard or private functions (%s,%s)",
  async (loaded, hidden) => {
    const index = await Effect.runPromise(
      refresh.pipe(
        Effect.provide(engine(loaded, hidden).pipe(Layer.provideMerge(worker)))
      )
    );
    assert.equal(index.size, 0);
  }
);
test("a failed inventory read clears the catalog", async () => {
  const index = await Effect.runPromise(refresh.pipe(Effect.provide(worker)));
  assert.equal(index.size, 0);
});
const { proof: _, ...unproved } = proved;
test.each([
  ["proved", proved, true],
  [
    "no answer to the last check, but it worked before",
    { ...proved, proof: "unreachable", proved_at: "2026-01-01T00:00:00Z" },
    true,
  ],
  [
    "another service's API is off",
    { ...proved, apis_off: { services: ["other"] } },
    true,
  ],
  ["its API is off", { ...proved, apis_off: { services: ["example"] } }, false],
  ["its service is off", { ...proved, services: ["other"] }, false],
  ["never reached", { ...proved, proof: "unreachable" }, false],
  [
    "worked before, but its credential cannot be read",
    {
      ...proved,
      proof: "unreachable",
      proved_at: "2026-01-01T00:00:00Z",
      trouble: "saved_unreadable",
    },
    false,
  ],
  ["its server is blocked", { ...proved, site_blocked: true }, false],
  ["a sign-in its own worker drives", { account: "example" }, false],
  ["refused", { ...proved, proof: "refused" }, false],
  ["unpaid", { ...proved, proof: "unpaid" }, false],
  ["still checking", { ...proved, proof: "checking" }, false],
  ["nothing shows it works", { ...proved, proof: "none" }, false],
  ["no word on it", unproved, false],
  ["being removed", { ...proved, removing: true }, false],
  ["expired", { ...unproved, status: "needs_sign_in" }, false],
  ["accounts not read", undefined, false],
] as const)(
  "a login is called connected only when its account works: %s",
  async (_state, account, connected) => {
    const sources = Layer.mergeAll(
      engine(true, false),
      connect,
      account === undefined ? Layer.empty : holds(account)
    );
    const index = await Effect.runPromise(
      refresh.pipe(Effect.provide(sources.pipe(Layer.provideMerge(worker))))
    );
    assert.equal(
      Boolean(lookup(index, "https://shared.example.org/store/item")),
      connected
    );
    assert.equal(lookup(index, "https://shared.example.org/other"), undefined);
    assert.equal(
      lookup(index, "https://store.example.org/login")?.login === true,
      connected
    );
  }
);

test("a stuck site registry times out independently and Connect remains usable", async () => {
  const sources = Layer.mergeAll(engine(true, false), connect, holds(proved));
  const stalled = testLayer({
    name: "browser-hints",
    intercept: ({ functionId }, proceed) =>
      functionId === siteHosts.id ? Effect.never : proceed,
  });
  const index = await Effect.runPromise(
    refresh.pipe(Effect.provide(sources.pipe(Layer.provideMerge(stalled))))
  );
  assert.equal(lookup(index, "https://store.example.org/login")?.login, true);
});
