// The settings when they are broken: each falls back by itself, and the log names it.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { call } from "iii-effect";
import { defineFunction } from "iii-effect/contract";
import { test } from "vitest";

import { settings } from "../src/settings.ts";
import { gitlab, ok } from "./fixtures.ts";

test("each setting falls back alone: broken, it is what it was by default", () => {
  const read = Schema.decodeUnknownSync(Schema.toCodecJson(settings.schema));
  assert.deepEqual(read({ logLines: "x", perPage: 0, pollSeconds: 90 }), {
    ...read({}),
    pollSeconds: 90,
  });
  // One there was before is passed over, whatever it holds.
  assert.deepEqual(
    read({
      gitlabsWithoutInstanceVariables: ["gitlab.example.com"],
      perPage: 5,
    }),
    { ...read({}), perPage: 5 }
  );
  // An empty list is every account, so a broken one is not taken for it: nobody's is watched.
  const broadly = read({}).eventAccounts;
  assert.deepEqual(broadly, []);
  for (const stored of [
    { eventAccounts: "work" },
    { eventAccounts: ["work", 5] },
    { eventAccounts: [""] },
    "no settings",
  ]) {
    const { eventAccounts, ...others } = read(stored);
    assert.deepEqual(eventAccounts, ["no account"]);
    assert.deepEqual({ ...others, eventAccounts: [] }, read({}));
  }
});

test("the log names what is broken, never what it held, while the worker runs", async () => {
  let stored: Schema.Json = {};
  const events: string[] = [];
  const { run } = gitlab(ok([]), {
    onEvent: (event) => {
      events.push(JSON.stringify(event));
    },
    intercept: ({ functionId }, proceed) => {
      if (functionId === "configuration::ensure") {
        return Effect.succeed({ action: "preserved" });
      }
      return functionId === "configuration::get"
        ? Effect.sync(() => ({ id: "test-worker", value: stored }))
        : proceed;
    },
    stored: true,
  });
  const changed = defineFunction({
    description: "The worker reads its settings again.",
    id: "test-worker::on-config-change",
    input: Schema.Struct({}),
    output: Schema.Unknown,
    readOnly: true,
  });
  const values: readonly Schema.Json[] = [
    { perPage: "x" },
    { eventAccounts: "office", logLines: -1 },
    "no settings",
  ];
  const result = await run(
    Effect.all(
      values.map((value) =>
        Effect.suspend(() => {
          stored = value;
          return call(changed, {});
        })
      )
    )
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const said = events.join("\n");
  for (const name of ["perPage", "logLines"]) {
    assert.ok(
      said.includes(`The setting ${name} cannot be read, so its default counts`)
    );
  }
  assert.ok(
    said.includes(
      "Every setting cannot be read, so the defaults count, and no account is watched for these events"
    )
  );
  assert.ok(
    said.includes(
      "The setting eventAccounts cannot be read, so no account is watched for these events"
    )
  );
  assert.ok(!said.includes("no settings"));
  assert.ok(!said.includes("office"));
});
