import assert from "node:assert/strict";

import { functions } from "agent-guard/contracts";
import { Effect, Layer } from "effect";
import { implement, serve, testLayer } from "iii-effect";
import { test } from "vitest";
import { siteHosts } from "web-sessions/contracts";

import { lookup } from "../src/catalog.ts";
import { expired, installed, refresh, services } from "../src/refresh.ts";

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
          vendor_host: "store.example.org",
        },
      ],
    })
  )
);
const needs = (stale: boolean) =>
  serve(
    implement(expired, () =>
      Effect.succeed({
        accounts: stale
          ? [{ account: "example", service: "suite", services: ["example"] }]
          : [],
      })
    )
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
test.each(["expired", "missing", "connected"])(
  "verify account status before suggesting a connected login (%s)",
  async (status) => {
    const sources = Layer.mergeAll(
      engine(true, false),
      connect,
      status === "missing" ? Layer.empty : needs(status === "expired")
    );
    const index = await Effect.runPromise(
      refresh.pipe(Effect.provide(sources.pipe(Layer.provideMerge(worker))))
    );
    assert.equal(
      lookup(index, "https://store.example.org/login")?.login === true,
      status === "connected"
    );
  }
);

test("a stuck site registry times out independently and Connect remains usable", async () => {
  const sources = Layer.mergeAll(engine(true, false), connect, needs(false));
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
