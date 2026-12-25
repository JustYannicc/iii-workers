// The real listeners on a PostgreSQL in memory, and requests the way Okta
// documents them, with made-up values:
// https://developer.okta.com/docs/api/openapi/okta-scim/guides/scim-20/
import assert from "node:assert/strict";
import type { Server } from "node:http";

import { Effect, Predicate, Redacted, Schema } from "effect";
import type { SqlClient } from "effect/sql";
import { acquire, createLeaseTable } from "iii-effect-adapters/generation";
import { privateSql } from "iii-effect-adapters/private-sql";

import { accessProvider } from "../src/gateway-provider.ts";
import { digest, issue, login, secret } from "../src/keys.ts";
import { listeners } from "../src/server.ts";
import { store } from "../src/store.ts";
import type { Policy } from "../src/trust.ts";
import { postgres } from "./postgres.ts";
import { policy as base } from "./write-fixture.ts";

export const scope = {
  provider: "example",
  organization: "org",
  workspace: "space",
  project: "project",
  product: "product",
  group: "research",
  expiresAt: 4_102_444_800_000,
};
const policy: Policy = {
  ...base,
  teams: [
    { group: { displayName: "Blue Team" }, team: "blue" },
    { group: "green-id", team: "green" },
  ],
  admins: [{ displayName: "Pool Admins" }, "admins-id"],
  toolsOnly: [{ displayName: "Tools" }],
  // The label is spelled like the name, so that only its form tells them apart.
  entitlements: [
    { ...scope, group: { displayName: "research", label: "research" } },
  ],
};

export const core = "urn:ietf:params:scim:schemas:core:2.0:";
const patchOp = ["urn:ietf:params:scim:api:messages:2.0:PatchOp"];
export const groups = "/scim/v2/Groups";
export const users = "/scim/v2/Users";
export const decode = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json))
);

const origin = (server: Server) => {
  const address = server.address();
  assert.ok(address !== null && !Predicate.isString(address));
  return `http://127.0.0.1:${address.port}`;
};

// The create request of the guide, with made-up values.
export const person = (name: string) => ({
  schemas: [`${core}User`],
  userName: `${name}@example.org`,
  name: { givenName: name, familyName: "Example" },
  emails: [{ primary: true, value: `${name}@example.org`, type: "work" }],
  displayName: `${name} Example`,
  locale: "en-US",
  externalId: `subject-${name}`,
  groups: [],
  password: "placeholder",
  active: true,
});
export const group = (displayName: string, members?: string[]) => ({
  schemas: [`${core}Group`],
  displayName,
  ...(members && {
    members: members.map((value) => ({ value, display: "someone" })),
  }),
});
export const operations = (...Operations: Schema.JsonObject[]) => ({
  schemas: patchOp,
  Operations,
});
export const rename = (id: string, displayName: string) =>
  operations({ op: "replace", value: { id, displayName } });
export const matches = (
  body: Schema.JsonObject,
  expected: Schema.JsonObject
) => {
  assert.partialDeepStrictEqual(body, expected);
};
export const services = Effect.gen(function* services() {
  yield* createLeaseTable;
  const generation = yield* acquire("example", secret(), 60_000);
  const bearer = secret();
  const { directory, api } = yield* listeners(
    generation,
    { policy, databaseUrl: "unused", scimDigest: digest(bearer) },
    0,
    0
  );
  const people = store(policy, Effect.void);
  const send = (
    method: string,
    path: string,
    body?: Schema.JsonObject,
    key = bearer
  ) =>
    Effect.promise(async () => {
      const server = path.startsWith("/scim/") ? directory : api;
      const response = await fetch(origin(server) + path, {
        method,
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/scim+json",
        },
        body: body === undefined ? null : JSON.stringify(body),
      });
      const text = await response.text();
      return {
        status: response.status,
        body: text === "" ? {} : decode(text),
      };
    });
  const create = (path: string, body: Schema.JsonObject) =>
    Effect.gen(function* created() {
      const reply = yield* send("POST", path, body);
      assert.equal(reply.status, 201);
      assert.ok(Predicate.isString(reply.body.id));
      return reply.body.id;
    });
  // A sign-in and a long-lived key, as a client would hold them.
  const signIn = (name: string) =>
    people.transact((tx) => {
      const { session } = login(tx, `subject-${name}`, tx.state.revision);
      return { session, key: issue(tx, session, "static", false).key };
    });
  // The team a key works for, or undefined once it has ended.
  const teamOf = ({ session, key }: { session: string; key: string }) =>
    Effect.gen(function* works() {
      const model = yield* send("POST", "/internal/verify", {}, key);
      const signedIn = yield* send("POST", "/internal/session", {}, session);
      assert.equal(model.status, signedIn.status);
      return model.status === 200 ? model.body.team : undefined;
    });
  // How the Gateway judges a request: before sending it and while it runs.
  const { port } = Schema.decodeUnknownSync(
    Schema.Struct({ port: Schema.Int })
  )(api.address());
  const gateway = accessProvider(port, generation);
  const verdict = ({ key }: { key: string }) =>
    gateway.verdict(
      { value: Redacted.make(key) },
      new AbortController().signal
    );
  const refused = (name: string) =>
    Effect.map(Effect.flip(signIn(name)), (failure) => failure.status === 400);
  return { send, create, signIn, teamOf, verdict, refused, people };
});

export const run = async <A>(
  program: Effect.Effect<A, unknown, SqlClient.SqlClient>
) =>
  await Effect.runPromise(program.pipe(Effect.provide(postgres), privateSql));
