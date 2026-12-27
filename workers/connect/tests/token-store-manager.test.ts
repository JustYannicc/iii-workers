// What connect sends when it changes a secret: the secrets worker's manager token where that worker
// announces one, and today's payload, to the letter, where it does not.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Layer, Option, Redacted } from "effect";
import type { Schema } from "effect";
import { testLayer } from "iii-effect";
import { afterAll, beforeAll, test } from "vitest";

import { engineTokenStore, TokenStore } from "../src/token-store.ts";

const TOKEN = "iiism_0123456789abcdef0123456789abcdef";
const NAME = "connect.todoist.personal";
const CHANGES = new Map<string, Schema.Json>([
  ["secrets::access", { consumers: ["connect", "web-sessions"] }],
  ["secrets::compare-and-set", { swapped: true }],
  ["secrets::delete", { deleted: true }],
]);
/** What the secrets worker says of the secret: a write over one leaves its readers as they were. */
const KEPT = {
  consumers: ["connect"],
  name: NAME,
  ref: `secret://${NAME}`,
  store: "vault",
};
let dir = "";

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), "connect-manager-token-"));
  writeFileSync(path.join(dir, "manager.token"), TOKEN);
});
afterAll(() => {
  rmSync(dir, { recursive: true });
});

/** The payload of each change connect makes, in order, against a store with this status. */
const sentTo = async (status: Schema.Json) => {
  const sent: unknown[] = [];
  const engine = testLayer({
    intercept: ({ functionId, payload }, proceed) => {
      if (functionId === "secrets::status") {
        return Effect.succeed(status);
      }
      if (functionId === "secrets::get") {
        return Effect.succeed(KEPT);
      }
      if (!CHANGES.has(functionId)) {
        return proceed;
      }
      sent.push([functionId, payload]);
      return Effect.succeed(CHANGES.get(functionId));
    },
    name: "connect",
  });
  await Effect.runPromise(
    Effect.gen(function* changed() {
      const store = yield* TokenStore;
      const [first, second] = [Redacted.make("one"), Redacted.make("two")];
      yield* store.write(NAME, first, Option.none(), ["web-sessions"]);
      yield* store.write(NAME, second, Option.some(first));
      yield* store.write(NAME, first, Option.some(second), ["web-sessions"]);
      yield* store.setReaders(NAME, ["web-sessions"]);
      yield* store.remove(NAME);
    }).pipe(
      Effect.provide(engineTokenStore.pipe(Layer.provideMerge(engine))),
      Effect.scoped
    )
  );
  return sent;
};

const expected = (proof: { readonly manager_token?: string }) => [
  [
    "secrets::compare-and-set",
    {
      consumers: ["connect", "web-sessions"],
      expected: null,
      name: NAME,
      value: "one",
      ...proof,
    },
  ],
  // A renewal is made as one of the secret's readers.
  [
    "secrets::compare-and-set",
    { consumers: ["connect"], expected: "one", name: NAME, value: "two" },
  ],
  [
    "secrets::compare-and-set",
    {
      consumers: ["connect", "web-sessions"],
      expected: "two",
      name: NAME,
      value: "one",
      ...proof,
    },
  ],
  // The readers a write names are set apart where the secret was there with others.
  [
    "secrets::access",
    {
      consumers: ["connect", "web-sessions"],
      name: NAME,
      store: "vault",
      ...proof,
    },
  ],
  [
    "secrets::access",
    {
      consumers: ["connect", "web-sessions"],
      name: NAME,
      store: "vault",
      ...proof,
    },
  ],
  ["secrets::delete", { name: NAME, ...proof }],
];

test("a secrets worker that announces no token gets the payloads it always got", async () => {
  assert.deepEqual(
    await sentTo({ backend: "onepassword", count: 1, keep_in_vault: [] }),
    expected({})
  );
});

test("one that announces a token gets it with every change but a renewal", async () => {
  assert.deepEqual(
    await sentTo({
      manager: {
        token_file: path.join(dir, "manager.token"),
        token_source: "file",
      },
    }),
    expected({ manager_token: TOKEN })
  );
});
