// What a worker needs to be connected, held to what its source shows.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import type { Works } from "../packages/iii-effect/src/connections-contract.ts";
import { defineFunction } from "../packages/iii-effect/src/contract.ts";
import { connectionsProblems } from "./connections-needs.ts";
import type { ConnectionsInput } from "./connections-needs.ts";

const WIRED = {
  path: "src/index.ts",
  text: "const worker = layer({\n  connections: manifest.connections,\n  name: manifest.name,\n});",
};
const KIT = {
  path: "src/service.ts",
  text: 'import { defineService } from "connect/service";',
};
const SITE = {
  path: "src/site.ts",
  text: 'import { defineSite } from "web-sessions/site";',
};
const SETTINGS = {
  path: "src/settings.ts",
  text: "export const settings = defineSettings({\n  schema: Schema.Struct({\n    apiKey: SecretRef.annotate({}),\n  }),\n});",
};
const NESTED = {
  path: "src/usage/history-settings.ts",
  text: "export const History = Schema.Struct({\n  adminKey: SecretRef.check(),\n});",
};
const CONTRACT = {
  path: "src/contracts.ts",
  text: "input: Schema.Struct({ password: SecretRef }),",
};

/** A worker whose key is the setting named, beside settings and a contract holding SecretRefs. */
const keySetting = (setting: string) => ({
  declared: { needs: [{ key: { setting } }] },
  sources: [WIRED, SETTINGS, NESTED, CONTRACT],
});

const worker = (overrides: Partial<ConnectionsInput>): ConnectionsInput => ({
  contracts: [],
  declared: { needs: [] },
  dependencies: [],
  name: "sample",
  sources: [WIRED],
  ...overrides,
});

test("a worker that needs nothing and hands [] to its layer passes", () => {
  assert.deepEqual(connectionsProblems(worker({})), []);
});

test("a worker that says nothing, or something that is no declaration, fails", () => {
  assert.match(
    connectionsProblems(worker({ declared: undefined })).join("\n"),
    /says nothing of what it needs/u
  );
  assert.match(
    connectionsProblems(worker({ declared: { needs: ["everything"] } })).join(
      "\n"
    ),
    /is not a declaration/u
  );
});

test("a worker that uses connect says account, and one that says it depends on connect", () => {
  assert.match(
    connectionsProblems(
      worker({ dependencies: ["connect"], sources: [WIRED, KIT] })
    ).join("\n"),
    /does not say "account"/u
  );
  assert.deepEqual(
    connectionsProblems(
      worker({
        declared: { needs: ["account"] },
        dependencies: ["connect"],
        sources: [WIRED, KIT],
      })
    ),
    []
  );
  assert.match(
    connectionsProblems(worker({ declared: { needs: ["account"] } })).join(
      "\n"
    ),
    /does not depend on connect/u
  );
});

test("a worker that drives a site through web-sessions says sign_in_by_hand", () => {
  assert.match(
    connectionsProblems(
      worker({ dependencies: ["web-sessions"], sources: [WIRED, SITE] })
    ).join("\n"),
    /does not say "sign_in_by_hand"/u
  );
  assert.deepEqual(
    connectionsProblems(
      worker({
        declared: { needs: ["sign_in_by_hand"] },
        dependencies: ["web-sessions"],
        sources: [WIRED, SITE],
      })
    ),
    []
  );
});

test("a key setting is a SecretRef in a file of settings, a nested one by its path", () => {
  assert.deepEqual(connectionsProblems(worker(keySetting("apiKey"))), []);
  assert.deepEqual(
    connectionsProblems(worker(keySetting("history.adminKey"))),
    []
  );
  assert.match(
    connectionsProblems(worker(keySetting("token"))).join("\n"),
    /no setting of that name is a SecretRef/u
  );
  // A SecretRef field of a contract is an argument, not a setting.
  assert.match(
    connectionsProblems(worker(keySetting("password"))).join("\n"),
    /no setting of that name is a SecretRef/u
  );
});

test("a key read from the environment says why, and src/ reads it", () => {
  const read = {
    path: "src/environment.ts",
    text: 'const key = process.env.HISTORY_KEY ?? "";',
  };
  const env = (why: string, sources = [WIRED, read]) => ({
    declared: { needs: [{ key: { env: "HISTORY_KEY", why } }] },
    sources,
  });
  assert.deepEqual(
    connectionsProblems(worker(env("generated on the machine"))),
    []
  );
  assert.match(
    connectionsProblems(worker(env(" "))).join("\n"),
    /with no why/u
  );
  assert.match(
    connectionsProblems(worker(env("generated", [WIRED]))).join("\n"),
    /which src\/ never reads/u
  );
});

test("a declaration its layer is not handed is never served", () => {
  assert.match(
    connectionsProblems(worker({ sources: [KIT] })).join("\n"),
    /is not handed its declaration/u
  );
});

const read = {
  description: "Reads what the key opens.",
  error: Schema.Union([
    Schema.TaggedStruct("KeyMissing", {}),
    Schema.TaggedStruct("KeyRefused", {}),
  ]),
  id: "sample::status",
  input: Schema.Struct({ fresh: Schema.optionalKey(Schema.Boolean) }),
  output: Schema.Struct({}),
  readOnly: true,
} as const;
const WORKS: typeof Works.Type = {
  not_set: ["KeyMissing"],
  read: read.id,
  refused: ["KeyRefused"],
};
const declaring = (works: typeof WORKS) => ({
  contracts: [defineFunction(read)],
  ...keySetting("apiKey"),
  declared: {
    needs: [{ key: { setting: "apiKey" } }],
    settings: { field: "apiKey" },
    works,
  },
});

test("the failures it names are ones its read has, each once, and at least one", () => {
  const said = (works: Partial<typeof WORKS>) =>
    connectionsProblems(worker(declaring({ ...WORKS, ...works }))).join("\n");
  // Words of the schema itself are no failures.
  for (const word of ["_tag", "object", "string", "properties"]) {
    assert.match(said({ refused: [word] }), /does not declare/u, word);
  }
  assert.match(said({ not_set: [], refused: [] }), /names no failure/u);
  const [first] = [...WORKS.not_set, ...WORKS.refused];
  assert.ok(first !== undefined);
  assert.match(said({ not_set: [first], refused: [first] }), /one twice/u);
});

test("how to tell whether its key works names a read of its own that connect can call", () => {
  assert.deepEqual(connectionsProblems(worker(declaring(WORKS))), []);
  const said = (overrides: Partial<ConnectionsInput>) =>
    connectionsProblems(worker(overrides)).join("\n");
  for (const id of ["other::status", "sample::missing"]) {
    assert.match(
      said(declaring({ ...WORKS, read: id })),
      /no function of its own/u
    );
  }
  const served = (contracts: ConnectionsInput["contracts"]) =>
    said({ ...declaring(WORKS), contracts });
  assert.match(
    served([
      defineFunction({ ...read, onBehalf: "nobody_else", readOnly: false }),
    ]),
    /is not readOnly/u
  );
  assert.match(
    served([defineFunction({ ...read, returnsCredential: "a key" })]),
    /hands out a credential/u
  );
  assert.match(
    served([defineFunction({ ...read, callers: "app" })]),
    /connect may not call/u
  );
  assert.match(
    served([
      defineFunction({ ...read, input: Schema.Struct({ id: Schema.String }) }),
    ]),
    /refuses \{\}/u
  );
  assert.match(
    said(declaring({ ...WORKS, refused: ["KeyRefusd"] })),
    /names the failure KeyRefusd/u
  );
  assert.match(
    said({
      ...declaring(WORKS),
      declared: { needs: [{ key: { setting: "apiKey" } }], works: WORKS },
    }),
    /does not name both/u
  );
});
