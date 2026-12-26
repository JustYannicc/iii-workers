import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import { jsonFormat } from "../packages/iii-effect/src/json-format.ts";
import {
  answerSchema,
  credentialFields,
  credentialProblems,
  grownAllowed,
  staleAllowed,
} from "./credentials.ts";
import type { CredentialContract } from "./credentials.ts";

const answer = (schema: Schema.Top) => answerSchema(jsonFormat(schema));

const fields = (schema: Schema.Top) =>
  credentialFields(answer(schema)).map(({ path }) => path);

const PRIVATE =
  'import "iii-effect/private";\nimport { Layer } from "effect";\n';
const DENIED = 'version: 1\nrules:\n  - "!shop::keys::get"\n';

const shop = (
  contract: Partial<CredentialContract>,
  worker: Partial<Parameters<typeof credentialProblems>[0]> = {}
) =>
  credentialProblems({
    allowed: {},
    contracts: [
      {
        id: "shop::keys::get",
        output: answer(Schema.Struct({ id: Schema.String })),
        ...contract,
      },
    ],
    deny: ["shop::keys::*"],
    entry: PRIVATE,
    name: "shop",
    permissions: DENIED,
    ...worker,
  });

test("a field named like a credential is found, in any case or separator, nested or in a list", () => {
  for (const name of [
    "jwt",
    "token",
    "access_token",
    "refreshToken",
    "id_token",
    "session_token",
    "secret",
    "client_secret",
    "password",
    "app_password",
    "private_key",
    "privateKey",
    "api_key",
    "access_key",
    "secret_key",
    "cookie",
    "authorization",
    "bearer",
    "credential",
    "credentials_json",
  ]) {
    assert.deepEqual(
      fields(Schema.Struct({ [name]: Schema.String })),
      [name],
      name
    );
  }
  assert.deepEqual(
    fields(
      Schema.Struct({
        items: Schema.Array(
          Schema.Struct({ jwt: Schema.NullOr(Schema.String) })
        ),
      })
    ),
    ["items.jwt"]
  );
  assert.deepEqual(
    fields(Schema.Struct({ tokens: Schema.Array(Schema.String) })),
    []
  );
  assert.deepEqual(
    fields(Schema.Struct({ session_token: Schema.Array(Schema.String) })),
    ["session_token"]
  );
});

test("a cursor, a reference, a number and a plain key are no credential", () => {
  assert.deepEqual(
    fields(
      Schema.Struct({
        cursor: Schema.String,
        expires_in: Schema.String,
        idempotency_key: Schema.String,
        key: Schema.String,
        nextPageToken: Schema.String,
        next_page_token: Schema.String,
        public_key: Schema.String,
        secret: Schema.String.check(Schema.isPattern(/^secret:\/\/\w+$/u)),
        signing_secret: Schema.String.annotate({
          description: "A secret:// reference to where it is kept.",
        }),
        start_page_token: Schema.String,
        sync_token: Schema.String,
        syncToken: Schema.String,
        token_count: Schema.Int,
        token_type: Schema.String,
      })
    ),
    []
  );
});

test("a description that only mentions secret:// does not make a field a reference", () => {
  assert.deepEqual(
    fields(
      Schema.Struct({
        given: Schema.String.annotate({
          description: "A secret:// reference to where it is kept.",
        }),
        name: Schema.String.annotate({ description: "secret://GRAFANA_TOKEN" }),
        token: Schema.String.annotate({
          description: "The new token; keep it as secret://NAME.",
        }),
      })
    ),
    ["token"]
  );
});

test("a key, or any field, that its description calls a credential is found", () => {
  assert.deepEqual(
    fields(
      Schema.Struct({
        signing_key: Schema.String.annotate({
          description: "The credential webhooks are signed with.",
        }),
        value: Schema.String.annotate({
          description: "A credential for the key service.",
        }),
      })
    ),
    ["signing_key", "value"]
  );
});

test("an unmarked answer with a credential field is a problem; listed with why, it is not", () => {
  const output = answer(Schema.Struct({ jwt: Schema.String }));
  const [problem] = shop({ output });
  assert.match(
    problem ?? "",
    /shop::keys::get answers jwt, named like a credential\. Fix:/u
  );
  assert.deepEqual(
    shop(
      { output },
      { allowed: { "shop::keys::get": { jwt: "A test's own value." } } }
    ),
    []
  );
});

test("a credential marked is denied to agents twice and kept off traces, or each says what is missing", () => {
  const marked = {
    output: answer(Schema.Struct({ jwt: Schema.String })),
    returnsCredential: "The checkout page, which hands it to the card form.",
  };
  assert.deepEqual(shop(marked), []);
  const problems = shop(marked, {
    deny: ["other::*"],
    entry: 'import { Layer } from "effect";\n',
    permissions: "version: 1\nrules: []\n",
  });
  assert.equal(problems.length, 3);
  assert.match(problems[0] ?? "", /agent-guard's default deny list/u);
  assert.match(problems[1] ?? "", /"!shop::keys::get"/u);
  assert.match(problems[2] ?? "", /iii-effect\/private/u);
  const optedOut = shop(marked, {
    entry: `// Trace payloads stay on: a test.\n${PRIVATE}`,
  });
  assert.equal(optedOut.length, 1);
});

test("a contract the worker holds for another worker's function is that worker's to mark", () => {
  assert.deepEqual(
    shop({
      id: "auth::get_token",
      output: answer(Schema.Struct({ access_token: Schema.String })),
    }),
    []
  );
});

test("the allow list only shrinks, and an entry the check no longer flags is stale", () => {
  const before = { "shop::keys::get": { jwt: "why" } };
  assert.deepEqual(grownAllowed(before, before), []);
  assert.match(
    grownAllowed({ ...before, "shop::other": { token: "why" } }, before)[0] ??
      "",
    /gained shop::other token: the list only shrinks/u
  );
  assert.deepEqual(
    staleAllowed(before, new Map([["shop::keys::get", ["jwt"]]])),
    []
  );
  assert.match(
    staleAllowed(before, new Map([["shop::keys::get", []]]))[0] ?? "",
    /allows shop::keys::get jwt, which the check no longer flags/u
  );
});
