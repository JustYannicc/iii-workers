// A worker's declaration of what it needs to be connected is served as <worker>::connections,
// read-only, for the Connections overview; one that is not a declaration stops the worker.
import assert from "node:assert/strict";

import { ConfigProvider, Effect, Exit, Layer } from "effect";
import { test } from "vitest";

import type { ConnectionsGiven } from "../src/connections.ts";
import {
  call,
  connectionsContract,
  servedConnections,
  testLayer,
} from "../src/index.ts";

/** Calls `test::connections` on a test engine that serves `given`. */
const asked = async (given: ConnectionsGiven) =>
  await Effect.runPromiseExit(
    call(connectionsContract("test"), {}).pipe(
      Effect.provide(
        servedConnections(given).pipe(
          Layer.provideMerge(testLayer({ name: "test" }))
        )
      )
    )
  );

test("what a worker needs is served as it declares it, and nothing is []", async () => {
  const needs = await asked({
    needs: [
      "account",
      { key: { setting: "api_key" } },
      {
        key: {
          env: "ANKI_FOLDER",
          why: "a folder on the machine, not a secret",
        },
      },
    ],
  });
  assert.ok(Exit.isSuccess(needs), String(needs));
  assert.deepEqual(needs.value, {
    needs: [
      "account",
      { key: { setting: "api_key" } },
      {
        key: {
          env: "ANKI_FOLDER",
          why: "a folder on the machine, not a secret",
        },
      },
    ],
  });
  const none = await asked({ needs: [] });
  assert.ok(Exit.isSuccess(none), String(none));
  assert.deepEqual(none.value, { needs: [] });
});

test("how to tell whether its key works is served as declared, and half of it stops the worker", async () => {
  const given = {
    needs: [{ key: { setting: "api_key" } }],
    works: {
      not_set: ["KeyMissing"],
      read: "test::status",
      refused: ["KeyRefused"],
    },
  };
  const exit = await asked(given);
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, given);
  const half = await asked({
    ...given,
    works: { ...given.works, read: "" },
  });
  assert.ok(Exit.isFailure(half));
});

const withLimits = (id: string) => ({
  needs: [],
  limits_page: { id, label: "Usage" },
});

test("a worker can link its limits page by console id", async () => {
  const result = await asked(withLimits("test-usage"));
  assert.ok(Exit.isSuccess(result));
  assert.deepEqual(result.value, withLimits("test-usage"));
});

test.each(["https://example.org", "../other", "other/path", ""])(
  "a limits link rejects %j as a page id",
  async (id) => {
    assert.ok(Exit.isFailure(await asked(withLimits(id))));
  }
);

test("a declaration that is not one stops the worker", async () => {
  const exit = await asked({ needs: ["everything"] });
  assert.ok(Exit.isFailure(exit));
  assert.match(String(exit.cause), /SchemaError[\s\S]*sign_in_by_hand/u);
});

test("the function is read-only and internal, so listings and agents' permissions treat it as a read", () => {
  const { id, internal, readOnly } = connectionsContract("test");
  assert.equal(id, "test::connections");
  assert.equal(readOnly, true);
  assert.equal(internal, true);
});

test.each([
  ["", "test"],
  ["custom-example", "custom-example"],
])(
  "settings use the worker's entry when III_CONFIG_NAME is '%s'",
  async (configured, expected) => {
    const definition = {
      name: "Example",
      needs: [],
      settings: { field: "region" },
    };
    const answer = await Effect.runPromise(
      call(connectionsContract("test"), {}).pipe(
        Effect.provide(
          servedConnections(definition).pipe(
            Layer.provide(
              ConfigProvider.layer(
                ConfigProvider.fromEnv({ env: { III_CONFIG_NAME: configured } })
              )
            ),
            Layer.provideMerge(testLayer({ name: "test" }))
          )
        )
      )
    );
    assert.deepEqual(answer, {
      ...definition,
      settings: { configuration_id: expected, field: "region" },
    });
  }
);
