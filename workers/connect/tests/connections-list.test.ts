// What every installed worker says it needs to be connected, as the Connections page reads it: each
// worker the engine lists is asked for its `<worker>::connections`; one that serves none is left out.
import assert from "node:assert/strict";

import { Effect, Exit, Layer } from "effect";
import { createLogger } from "evlog";
import {
  call,
  CallFailed,
  connectionsContract,
  EvlogLogger,
  implement,
  serve,
  testLayer,
} from "iii-effect";
import { status } from "onepassword/contracts";
import { test } from "vitest";

import { configurationList, workersList } from "../src/callees.ts";
import { listConnectionsLive } from "../src/connections-list.ts";
import { listConnections } from "../src/contracts.ts";
import { operatorLayer } from "../src/operator.ts";
import { connectionsListPhrases } from "../src/phrases/connections-list.ts";
import { sharedAnswersLayer } from "../src/shared-answers.ts";
import { stockConnectionsLayer } from "../src/stock-connections.ts";

/** The engine lists these workers; `reader` and `exa` declare, `configuration` serves none. */
const engine = Layer.mergeAll(
  serve(
    implement(workersList, () =>
      Effect.succeed({
        workers: [
          { name: "exa", status: "connected" },
          { name: "reader", status: "connected" },
          { name: "configuration", status: "available" },
          { name: null, status: "connected" },
        ],
      })
    )
  ),
  serve(
    implement(connectionsContract("exa"), () =>
      Effect.succeed({ needs: ["account" as const] })
    )
  ),
  serve(
    implement(connectionsContract("reader"), () =>
      Effect.succeed({ needs: [] })
    )
  )
).pipe(Layer.provideMerge(testLayer({ name: "connect" })));

test("each installed worker's declaration is listed, and a worker that serves none is left out", async () => {
  const exit = await Effect.runPromiseExit(
    listConnectionsLive.handler({}).pipe(
      Effect.provide(
        Layer.mergeAll(
          engine,
          stockConnectionsLayer,
          sharedAnswersLayer,
          operatorLayer({}),
          Layer.sync(EvlogLogger, () => createLogger())
        )
      )
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, {
    workers: [
      { needs: ["account"], worker: "exa" },
      { needs: [], worker: "reader" },
    ],
  });
});

const declared = {
  name: "1Password",
  needs: [
    { key: { env: "OP_SERVICE_ACCOUNT_TOKEN", why: "Set on the server." } },
  ],
  settings: { configuration_id: "custom-backend", field: "vault" },
};
const ready = {
  reachable: true,
  reason: "ok",
  token: true,
  vault: true,
} as const;

const listed = async (
  answer: typeof status.output.Type | "refused" | "missing",
  older = false
) => {
  const asked: string[] = [];
  const inputs: unknown[] = [];
  const worker = Layer.mergeAll(
    serve(listConnectionsLive).pipe(
      Layer.provide([
        stockConnectionsLayer,
        sharedAnswersLayer,
        operatorLayer({}),
      ])
    ),
    serve(
      implement(workersList, () =>
        Effect.succeed({
          workers: [
            { name: "onepassword", status: "connected" },
            { name: "onepassword", status: "connected" },
          ],
        })
      )
    ),
    serve(
      implement(connectionsContract("onepassword"), () =>
        Effect.succeed(
          older ? { needs: declared.needs, name: declared.name } : declared
        )
      )
    ),
    serve(
      implement(configurationList, () =>
        Effect.succeed({
          configurations: [
            {
              id: declared.settings.configuration_id,
              metadata: { ui_form: "onepassword" },
            },
          ],
        })
      )
    ),
    answer === "missing"
      ? Layer.empty
      : serve(
          implement(status, (input) => {
            inputs.push(input);
            return Effect.succeed(answer === "refused" ? ready : answer);
          })
        )
  ).pipe(
    Layer.provideMerge(
      testLayer({
        caller: { worker: "connect" },
        name: "connect",
        intercept: ({ functionId }, proceed) => {
          asked.push(functionId);
          return answer === "refused" && functionId === status.id
            ? Effect.fail(
                new CallFailed({
                  code: "invocation_failed",
                  functionId,
                  message: "PRIVATE_FAILURE",
                })
              )
            : proceed;
        },
      })
    )
  );
  const result = await Effect.runPromise(
    call(listConnections, {}).pipe(Effect.provide(worker))
  );
  assert.deepEqual(asked, [
    listConnections.id,
    workersList.id,
    "onepassword::connections",
    status.id,
    ...(older ? [configurationList.id] : []),
  ]);
  assert.deepEqual(
    inputs,
    answer === "missing" || answer === "refused" ? [] : [{}]
  );
  return result;
};

const rowWith = (state: string, said: string) => ({
  workers: [{ ...declared, worker: "onepassword", status: { state, said } }],
});

test("one installed 1Password row, with the worker's settings and only its ordinary status read", async () => {
  assert.deepEqual(
    await listed(ready),
    rowWith("working", "Your 1Password vault is available.")
  );
  assert.deepEqual(
    await listed({
      ...ready,
      reachable: false,
      reason: "vault_not_set",
      vault: false,
    }),
    rowWith("needs_attention", "Choose a vault in settings.")
  );
  assert.deepEqual(
    await listed({ ...ready, reachable: false, reason: "rate_limited" }),
    rowWith("cant_check", "1Password is limiting requests. Try again later.")
  );
});

test("a Connect server that is down is marked as the person's own", async () => {
  const { workers } = await listed({
    ...ready,
    reachable: false,
    reason: "connect_server_unreachable",
    through: "connect_server",
  });
  assert.deepEqual(workers[0]?.status, {
    down: "own_server",
    said: connectionsListPhrases["connections-list.connect_server_unreachable"],
    state: "cant_check",
  });
});

test.each([
  "missing",
  "refused",
  { ...ready, reachable: false },
  { ...ready, token: false },
  { ...ready, vault: false },
] as const)(
  "a missing, refused or inconsistent status (%j) keeps the settings available",
  async (answer) => {
    assert.deepEqual(
      await listed(answer),
      rowWith("cant_check", "Could not check 1Password. Try again later.")
    );
  }
);

test("an earlier declaration gets the unique 1Password form without reading a setting", async () => {
  assert.deepEqual(
    await listed(ready, true),
    rowWith("working", "Your 1Password vault is available.")
  );
});
