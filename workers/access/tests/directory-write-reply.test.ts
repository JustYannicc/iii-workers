import assert from "node:assert/strict";
import type { Server } from "node:http";

import { Effect, Predicate } from "effect";
import type { Schema } from "effect";
import { SqlClient } from "effect/sql";
import { acquire, createLeaseTable } from "iii-effect-adapters/generation";
import { privateSql } from "iii-effect-adapters/private-sql";
import { test } from "vitest";

import { digest, issue, secret, verify } from "../src/keys.ts";
import { listeners } from "../src/server.ts";
import { postgres, postgresWithLoss } from "./postgres.ts";
import {
  afterTransaction,
  policy,
  prepared,
  snapshot,
} from "./write-fixture.ts";

const origin = (server: Server) => {
  const address = server.address();
  assert.ok(address !== null && !Predicate.isString(address));
  return `http://127.0.0.1:${address.port}`;
};

const services = Effect.gen(function* services() {
  const fixture = yield* prepared;
  yield* createLeaseTable;
  const generation = yield* acquire("example", secret(), 60_000);
  const bearer = secret();
  let loseReturn = false;
  const sql = afterTransaction(
    fixture.sql,
    Effect.suspend(() =>
      loseReturn ? Effect.die("lost local result") : Effect.void
    )
  );
  const { directory, api } = yield* listeners(
    generation,
    { policy, databaseUrl: "unused", scimDigest: digest(bearer) },
    0,
    0
  ).pipe(Effect.provideService(SqlClient.SqlClient, sql));
  const send = (
    method: string,
    path: string,
    body: Schema.JsonObject,
    key = bearer
  ) =>
    Effect.promise(async () => {
      const base = path.startsWith("/scim/") ? directory : api;
      const response = await fetch(origin(base) + path, {
        method,
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
        },
        body: method === "GET" ? null : JSON.stringify(body),
      });
      return {
        status: response.status,
        type: response.headers.get("content-type"),
        location: response.headers.get("location"),
        text: await response.text(),
      };
    });
  return {
    ...fixture,
    send,
    lose: () => {
      loseReturn = true;
    },
  };
});

const users = "/scim/v2/Users";
const user = {
  schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
  externalId: "second",
  userName: "two",
  active: true,
};

test("SCIM returns committed resources and empty deletion even when the local return fails", async () => {
  await Effect.runPromise(
    Effect.gen(function* edit() {
      const { send, sql, lose } = yield* services;
      lose();
      const created = yield* send("POST", users, user);
      assert.equal(created.status, 201);
      assert.equal(created.type, "application/scim+json");
      const path = created.location;
      assert.ok(path !== null && path.startsWith(`${users}/`));
      assert.ok(created.text.includes(path));
      const conflict = yield* send("POST", users, user);
      assert.equal(conflict.status, 409);
      const replaced = yield* send("PUT", path, {
        ...user,
        userName: "renamed",
      });
      assert.equal(replaced.status, 200);
      assert.ok(replaced.text.includes('"userName":"renamed"'));
      const changed = yield* send("PATCH", path, {
        schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
        Operations: [{ op: "replace", path: "active", value: false }],
      });
      assert.equal(changed.status, 200);
      assert.ok(changed.text.includes('"active":false'));
      const deleted = yield* send("DELETE", path, {});
      assert.equal(deleted.status, 204);
      assert.equal(deleted.text, "");
      assert.equal((yield* send("DELETE", path, {})).status, 404);
      assert.deepEqual(
        yield* sql`SELECT action FROM access_audit WHERE action LIKE 'scim.%' ORDER BY sequence`,
        ["POST", "PUT", "PATCH", "DELETE"].map((verb) => ({
          action: `scim.${verb}`,
        }))
      );
    }).pipe(Effect.scoped, Effect.provide(postgres), privateSql)
  );
});

test("SCIM refusal and lost COMMIT have different envelopes and readbacks", async () => {
  let armed = false;
  const db = postgresWithLoss((response) => {
    if (armed && response.includes("COMMIT\0")) {
      armed = false;
      return true;
    }
    return false;
  });
  await Effect.runPromise(
    Effect.gen(function* provision() {
      const { send, sql, directory, session } = yield* services;
      yield* sql`ALTER TABLE access_audit ADD CONSTRAINT reject_audit CHECK (false) NOT VALID`;
      const before = yield* snapshot;
      const refused = yield* send("DELETE", "/scim/v2/Groups/def", {});
      assert.equal(refused.status, 503);
      assert.equal(refused.type, "application/scim+json");
      assert.equal(
        refused.text,
        '{"schemas":["urn:ietf:params:scim:api:messages:2.0:Error"],"status":"503"}'
      );
      assert.deepEqual(yield* snapshot, before);
      yield* directory.transact((tx) => verify(tx, session, "session"));
      yield* sql`ALTER TABLE access_audit DROP CONSTRAINT reject_audit`;
      armed = true;
      const lost = yield* send("POST", users, user);
      assert.equal(armed, false);
      assert.equal(lost.status, 500);
      assert.equal(lost.location, null);
      assert.equal(
        lost.text,
        '{"schemas":["urn:ietf:params:scim:api:messages:2.0:Error"],"status":"500","detail":"Check the directory before repeating the change."}'
      );
      const read = yield* send(
        "GET",
        `${users}?filter=externalId%20eq%20%22second%22`,
        {}
      );
      assert.equal(read.status, 200);
      assert.ok(read.text.includes('"totalResults":1'));
      assert.equal(
        (yield* send("DELETE", "/scim/v2/Groups/def", {})).status,
        204
      );
      assert.equal(
        (yield* Effect.flip(
          directory.transact((tx) => verify(tx, session, "session"))
        )).status,
        401
      );
    }).pipe(Effect.scoped, Effect.provide(db), privateSql)
  );
});

test("Access refuses a rolled-back revocation and withholds a lost consumption result", async () => {
  await Effect.runPromise(
    Effect.gen(function* keys() {
      const { send, directory, session, admin, sql, lose } = yield* services;
      const grant = yield* directory.transact((tx) =>
        issue(tx, session, "tools", false)
      );
      const { credential } = yield* directory.transact((tx) =>
        verify(tx, grant.key, "tools")
      );
      yield* sql`ALTER TABLE events_admin_outbox ADD CONSTRAINT reject_event CHECK (false) NOT VALID`;
      const before = yield* snapshot;
      const denied = yield* send(
        "POST",
        "/internal/keys/revoke",
        { credential },
        admin
      );
      assert.equal(denied.status, 503);
      assert.equal(denied.text, '{"error":"unavailable"}');
      assert.deepEqual(yield* snapshot, before);
      lose();
      const lost = yield* send(
        "POST",
        "/internal/tools/consume",
        {},
        grant.key
      );
      assert.equal(lost.status, 500);
      assert.equal(lost.text, '{"error":"outcome_unknown"}');
      assert.equal(
        (yield* Effect.flip(
          directory.transact((tx) => verify(tx, grant.key, "tools"))
        )).status,
        401
      );
      const result = yield* send("POST", "/access/v1/logout", {}, session);
      assert.equal(result.status, 200);
      assert.equal(result.text, '{"revoked":true}');
    }).pipe(Effect.scoped, Effect.provide(postgres), privateSql)
  );
});

test("failed expiration cleanup refuses both starts before a flow begins", async () => {
  await Effect.runPromise(
    Effect.gen(function* starts() {
      const { send, sql, directory } = yield* services;
      yield* directory.transact((tx) => {
        for (const entry of tx.state.credentials) {
          entry.expiresAt = tx.now;
        }
      });
      yield* sql`ALTER TABLE access_directory ADD CONSTRAINT reject_cleanup CHECK (false) NOT VALID`;
      const before = yield* snapshot;
      const device = yield* send("POST", "/access/v1/device/start", {});
      const admin = yield* send("POST", "/access/v1/admin/start", {
        redirectUri: "http://127.0.0.1:53682/callback",
        codeChallenge: secret(),
      });
      for (const result of [device, admin]) {
        assert.equal(result.status, 503);
        assert.equal(result.text, '{"error":"unavailable"}');
      }
      assert.deepEqual(yield* snapshot, before);
    }).pipe(Effect.scoped, Effect.provide(postgres), privateSql)
  );
});
