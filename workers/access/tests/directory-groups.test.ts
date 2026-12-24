// Groups without an external ID, sent the way Okta documents its requests:
// https://developer.okta.com/docs/api/openapi/okta-scim/guides/scim-20/
import assert from "node:assert/strict";
import type { Server } from "node:http";

import { Effect, Predicate, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { acquire, createLeaseTable } from "iii-effect-adapters/generation";
import { privateSql } from "iii-effect-adapters/private-sql";
import { test } from "vitest";

import { digest, issue, login, secret, verify } from "../src/keys.ts";
import { listeners } from "../src/server.ts";
import { store } from "../src/store.ts";
import { PolicySchema } from "../src/trust.ts";
import type { Policy } from "../src/trust.ts";
import { postgres } from "./postgres.ts";
import { policy as base, snapshot } from "./write-fixture.ts";

const scope = {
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
  admins: [{ displayName: "Pool Admins" }],
  entitlements: [{ ...scope, heldBy: { displayName: "Research" } }],
};

const core = "urn:ietf:params:scim:schemas:core:2.0:";
const patchOp = ["urn:ietf:params:scim:api:messages:2.0:PatchOp"];
const groups = "/scim/v2/Groups";
const users = "/scim/v2/Users";
const decode = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json))
);

const origin = (server: Server) => {
  const address = server.address();
  assert.ok(address !== null && !Predicate.isString(address));
  return `http://127.0.0.1:${address.port}`;
};

// The create request of the guide, with made-up values.
const person = (name: string) => ({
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
const group = (displayName: string, members?: string[]) => ({
  schemas: [`${core}Group`],
  displayName,
  ...(members && {
    members: members.map((value) => ({ value, display: "someone" })),
  }),
});
const operations = (...Operations: Schema.JsonObject[]) => ({
  schemas: patchOp,
  Operations,
});
const rename = (id: string, displayName: string) =>
  operations({ op: "replace", value: { id, displayName } });
const matches = (body: Schema.JsonObject, expected: Schema.JsonObject) => {
  assert.partialDeepStrictEqual(body, expected);
};
const accepts = (ref: Schema.Json) =>
  Schema.is(PolicySchema)({
    ...base,
    teams: [{ group: ref, team: "blue" }],
  }) && Schema.is(PolicySchema)({ ...base, admins: [ref] });

const services = Effect.gen(function* services() {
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
  const refused = (name: string) =>
    Effect.map(Effect.flip(signIn(name)), (failure) => failure.status === 400);
  return { send, create, signIn, teamOf, refused, people };
});

const run = async <A>(
  program: Effect.Effect<A, unknown, SqlClient.SqlClient>
) =>
  await Effect.runPromise(program.pipe(Effect.provide(postgres), privateSql));

test("Okta's documented requests put people on their team, move them and take them off", async () => {
  await run(
    Effect.gen(function* guide() {
      const { send, create, signIn, teamOf, refused } = yield* services;
      const empty = { totalResults: 0, startIndex: 1, itemsPerPage: 0 };

      // Turning provisioning on, then assigning two people.
      for (const path of [
        `${users}?startIndex=1&count=2`,
        `${groups}?startIndex=1&count=100`,
        `${users}?filter=userName%20eq%20%22ann%40example.org%22&startIndex=1&count=100`,
      ]) {
        const reply = yield* send("GET", path);
        assert.equal(reply.status, 200);
        matches(reply.body, empty);
      }
      const ann = yield* create(users, person("ann"));
      const bob = yield* create(users, person("bob"));
      assert.equal((yield* send("GET", `${users}/${ann}`)).status, 200);

      // Pushing a group: look for it, create it, read it back.
      const find = `${groups}?filter=displayName%20eq%20%22Blue%20Team%22&startIndex=1&count=100`;
      matches((yield* send("GET", find)).body, empty);
      const blue = yield* create(groups, group("Blue Team", []));
      const found = yield* send("GET", find);
      matches(found.body, { totalResults: 1 });
      const read = yield* send("GET", `${groups}/${blue}`);
      assert.deepEqual(read.body, {
        id: blue,
        displayName: "Blue Team",
        members: [],
        schemas: [`${core}Group`],
        meta: { resourceType: "Group", location: `${groups}/${blue}` },
      });
      assert.ok(yield* refused("ann"));

      // Membership by PATCH: one request takes Bob off and puts Ann on.
      const swapped = yield* send(
        "PATCH",
        `${groups}/${blue}`,
        operations(
          { op: "remove", path: `members[value eq "${bob}"]` },
          {
            op: "add",
            path: "members",
            value: [{ value: ann, display: "ann@example.org" }],
          }
        )
      );
      assert.equal(swapped.status, 200);
      const annKeys = yield* signIn("ann");
      assert.equal(yield* teamOf(annKeys), "blue");
      assert.ok(yield* refused("bob"));

      // Okta repeats the name with every membership change.
      const same = yield* send(
        "PATCH",
        `${groups}/${blue}`,
        rename(blue, "Blue Team")
      );
      assert.equal(same.status, 200);
      assert.equal(yield* teamOf(annKeys), "blue");

      // Membership by PUT. Ann stays and keeps her keys.
      const both = yield* send("PUT", `${groups}/${blue}`, {
        ...group("Blue Team", [ann, bob]),
        id: blue,
      });
      assert.equal(both.status, 200);
      assert.equal(yield* teamOf(annKeys), "blue");
      const bobKeys = yield* signIn("bob");
      assert.equal(yield* teamOf(bobKeys), "blue");

      // A full push of the membership by PATCH, without Ann.
      const full = yield* send(
        "PATCH",
        `${groups}/${blue}`,
        operations({
          op: "replace",
          path: "members",
          value: [{ value: bob, display: "bob@example.org" }],
        })
      );
      assert.equal(full.status, 200);
      assert.equal(yield* teamOf(annKeys), undefined);
      assert.ok(yield* refused("ann"));
      assert.equal(yield* teamOf(bobKeys), "blue");

      // An empty list is a statement about members and empties the group.
      const emptied = yield* send(
        "PUT",
        `${groups}/${blue}`,
        group("Blue Team", [])
      );
      assert.equal(emptied.status, 200);
      assert.equal(yield* teamOf(bobKeys), undefined);

      // Deactivation, then deleting the group in the target app.
      yield* send("PUT", `${groups}/${blue}`, group("Blue Team", [ann, bob]));
      const [annAgain, bobAgain] = [yield* signIn("ann"), yield* signIn("bob")];
      const inactive = operations({ op: "replace", value: { active: false } });
      assert.equal(
        (yield* send("PATCH", `${users}/${bob}`, inactive)).status,
        200
      );
      assert.equal(yield* teamOf(bobAgain), undefined);
      assert.equal(yield* teamOf(annAgain), "blue");
      assert.equal((yield* send("DELETE", `${groups}/${blue}`)).status, 204);
      assert.equal(yield* teamOf(annAgain), undefined);
      assert.ok(yield* refused("ann"));
    }).pipe(Effect.scoped)
  );
});

test("a person's replacement has to repeat their external ID", async () => {
  await run(
    Effect.gen(function* replacing() {
      const { send, create } = yield* services;
      const ann = yield* create(users, person("ann"));
      const { externalId, ...without } = person("ann");
      // The guide's sample has none, and its sample answer had none either.
      const sample = yield* send("PUT", `${users}/${ann}`, {
        ...without,
        active: false,
      });
      assert.equal(sample.status, 400);
      const repeated = yield* send("PUT", `${users}/${ann}`, {
        ...without,
        externalId,
        active: false,
      });
      assert.equal(repeated.status, 200);
      assert.equal(repeated.body.active, false);
      // Nor can a person be created without the ID the issuer signs in with.
      assert.equal(
        (yield* send("POST", users, { ...without, userName: "other" })).status,
        400
      );
    }).pipe(Effect.scoped)
  );
});

test("a refused group request changes no member, key or session", async () => {
  await run(
    Effect.gen(function* refusals() {
      const { send, create, signIn, teamOf } = yield* services;
      const ann = yield* create(users, person("ann"));
      const bob = yield* create(users, person("bob"));
      const blue = yield* create(groups, group("Blue Team", [ann]));
      const green = yield* create(groups, {
        ...group("Green", [bob]),
        externalId: "green-id",
      });
      const annKeys = yield* signIn("ann");
      const bobKeys = yield* signIn("bob");
      const before = yield* snapshot;
      const named = group("Blue Team", [ann]);
      const replace = (value: Schema.JsonObject) =>
        operations({ op: "replace", value });
      const cases: [string, string, string, Schema.JsonObject, number][] = [
        ["no members", "PUT", blue, group("Blue Team"), 400],
        ["no members, new name", "PUT", blue, group("Red"), 400],
        [
          "no members, external ID",
          "PUT",
          green,
          { ...group("Green"), externalId: "green-id" },
          400,
        ],
        ["null members", "PUT", blue, { ...named, members: null }, 400],
        ["another ID", "PUT", blue, { ...named, id: green }, 400],
        ["a null ID", "PUT", blue, { ...named, id: null }, 400],
        ["another ID in a patch", "PATCH", blue, rename(green, "Red"), 400],
        [
          "another ID beside its own",
          "PATCH",
          blue,
          replace({ id: blue, ID: green }),
          400,
        ],
        [
          "adding its own ID",
          "PATCH",
          blue,
          operations({ op: "add", value: { id: blue } }),
          400,
        ],
        [
          "gaining an external ID",
          "PUT",
          blue,
          { ...named, externalId: "green-2" },
          400,
        ],
        [
          "gaining one in a patch",
          "PATCH",
          blue,
          replace({ externalId: "green-2" }),
          400,
        ],
        [
          "an external ID without a value",
          "PATCH",
          blue,
          operations({ op: "replace", path: "externalId" }),
          400,
        ],
        ["losing its external ID", "PUT", green, group("Green", [bob]), 400],
        ["a taken name", "PATCH", green, rename(green, "Blue Team"), 409],
        [
          "a taken name in capitals",
          "PUT",
          green,
          {
            ...group("BLUE TEAM", [bob]),
            externalId: "green-id",
          },
          409,
        ],
        [
          "a member nobody created",
          "PUT",
          blue,
          group("Blue Team", ["f"]),
          400,
        ],
        // The name is taken off with the rest of the request.
        [
          "a rename beside a refused change",
          "PATCH",
          blue,
          operations(
            { op: "replace", value: { displayName: "Red" } },
            { op: "replace", path: "members" }
          ),
          400,
        ],
      ];
      for (const [name, method, id, body, status] of cases) {
        const reply = yield* send(method, `${groups}/${id}`, body);
        assert.equal(reply.status, status, name);
        assert.deepEqual(yield* snapshot, before, name);
      }
      for (const name of ["Blue Team", "blue team"]) {
        const second = yield* send("POST", groups, group(name, [bob]));
        assert.equal(second.status, 409);
      }
      assert.deepEqual(yield* snapshot, before);
      assert.deepEqual(
        [yield* teamOf(annKeys), yield* teamOf(bobKeys)],
        ["blue", "green"]
      );
    }).pipe(Effect.scoped)
  );
});

test("a rename moves the rights at once and ends no one else's keys", async () => {
  await run(
    Effect.gen(function* renames() {
      const { send, create, signIn, teamOf, refused } = yield* services;
      const ann = yield* create(users, person("ann"));
      const bob = yield* create(users, person("bob"));
      const blue = yield* create(groups, group("Blue Team", [ann]));
      const green = yield* create(groups, {
        ...group("Green", [bob]),
        externalId: "green-id",
      });
      const other = yield* create(groups, group("Lunch", [ann, bob]));
      const to = (id: string, name: string) =>
        Effect.map(
          send("PATCH", `${groups}/${id}`, rename(id, name)),
          ({ status }) => {
            assert.equal(status, 200);
          }
        );
      const annKeys = yield* signIn("ann");
      const bobKeys = yield* signIn("bob");

      // Neither name is in the policy, and an external ID outlives any name.
      yield* to(other, "Dinner");
      yield* to(green, "Emerald");
      assert.equal(yield* teamOf(annKeys), "blue");
      assert.equal(yield* teamOf(bobKeys), "green");

      // A name counts exactly as written.
      yield* to(blue, "Blue team");
      assert.equal(yield* teamOf(annKeys), undefined);
      assert.ok(yield* refused("ann"));
      assert.equal(yield* teamOf(bobKeys), "green");

      // The name is free now. Whoever takes it has the team.
      yield* to(blue, "Red");
      yield* to(other, "Blue Team");
      const next = yield* signIn("ann");
      assert.equal(yield* teamOf(next), "blue");
      // Bob is in two teams, which grants neither, and his keys have ended.
      assert.equal(yield* teamOf(bobKeys), undefined);
      assert.ok(yield* refused("bob"));
    }).pipe(Effect.scoped)
  );
});

test("a name and an external ID never stand for each other", async () => {
  await run(
    Effect.gen(function* apart() {
      const { create, refused, people } = yield* services;
      const ann = yield* create(users, person("ann"));
      const bob = yield* create(users, person("bob"));
      const eve = yield* create(users, person("eve"));
      // Named like the external ID the policy maps, and the other way round.
      yield* create(groups, group("green-id", [ann]));
      yield* create(groups, {
        ...group("Elsewhere", [ann]),
        externalId: "Blue Team",
      });
      // Named as the policy says, but known by an external ID.
      yield* create(groups, {
        ...group("Blue Team", [ann]),
        externalId: "blue-id",
      });
      assert.ok(yield* refused("ann"));

      yield* create(groups, {
        ...group("Green", [bob, eve]),
        externalId: "green-id",
      });
      yield* create(groups, group("Pool Admins", [bob]));
      yield* create(groups, group("Research", [bob]));
      // Holds the label a restriction asks for, not the group that has it.
      yield* create(groups, {
        ...group("Label", [eve]),
        externalId: "research",
      });
      const rights = (name: string) =>
        people.transact((tx) => {
          const subject = `subject-${name}`;
          const { session } = login(tx, subject, tx.state.revision);
          const { key } = issue(tx, session, "short", false);
          return verify(tx, key, "verify").entitlements;
        });
      const administers = (name: string) =>
        people.transact((tx) => {
          const subject = `subject-${name}`;
          const { session } = login(tx, subject, tx.state.revision, "admin");
          return verify(tx, session, "session").admin;
        });
      assert.deepEqual(yield* rights("bob"), [scope]);
      assert.deepEqual(yield* rights("eve"), []);
      assert.equal(yield* administers("bob"), true);
      assert.equal((yield* Effect.flip(administers("eve"))).status, 400);
    }).pipe(Effect.scoped)
  );
});

test("a policy says which of the two it means, and a mistake does not start", () => {
  assert.ok(accepts("staff"));
  assert.ok(accepts({ displayName: "Équipe bleue (R&D)" }));
  for (const mistake of [
    "Blue Team",
    {},
    { displayName: "" },
    { displayName: " Blue" },
    { displayName: "Blue\n" },
    { displayname: "Blue" },
    { externalId: "staff" },
    { displayName: "Blue", externalId: "staff" },
  ]) {
    assert.equal(accepts(mistake), false, JSON.stringify(mistake));
  }
});

test("a directory from before opens with the same content and every key working", async () => {
  await run(
    Effect.gen(function* installed() {
      const sql = yield* SqlClient.SqlClient;
      const key = secret();
      yield* store(base, Effect.void).initialize;
      const document = `{"groups":[{"id":"def","externalId":"staff","displayName":"Staff","members":["abc"]}],"users":[{"id":"abc","externalId":"one","userName":"one","active":true}],"credentials":[{"id":"key","kind":"static","owner":"abc","digest":"${digest(key)}","parent":null,"issued":1,"expiresAt":4102444800000}],"counters":[],"revision":1,"enrollmentDigest":"unverified"}`;
      // The fingerprint this policy had before a policy could hold a name.
      yield* sql`UPDATE access_directory SET document=${document},
        fingerprint='dfddedc77fce6e5d4e32e977ebd9ea0e0a5f9309272b46ce266468bd573305e2'`;
      const opened = store(base, Effect.void);
      yield* opened.initialize;
      const [row] = yield* sql<{
        document: string;
      }>`SELECT document FROM access_directory`;
      assert.ok(row);
      assert.deepEqual(decode(row.document), decode(document));
      const { team } = yield* opened.transact((tx) =>
        verify(tx, key, "verify")
      );
      assert.equal(team, "blue");
    })
  );
});
