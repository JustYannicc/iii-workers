// People who leave and come back, sent the way Okta documents it for both kinds
// of app: one from its catalogue changes the status with PATCH, a custom app
// made with the App Integration Wizard sends every change as PUT.
// https://developer.okta.com/docs/api/openapi/okta-scim/guides/scim-20/
import assert from "node:assert/strict";

import { Effect, Redacted } from "effect";
import type { Schema } from "effect";
import { test } from "vitest";

import { login } from "../src/keys.ts";
import {
  core,
  group,
  groups,
  matches,
  operations,
  person,
  run,
  services,
  users,
} from "./scim-fixture.ts";
import { snapshot } from "./write-fixture.ts";

// The guide's sample body of a PUT. It has no external ID.
const sample = (id: string, name: string, active: boolean) => ({
  schemas: [`${core}User`],
  id,
  userName: `${name}@example.org`,
  name: { givenName: "Another", middleName: "Excited", familyName: "User" },
  emails: [
    {
      primary: true,
      value: `${name}@example.org`,
      type: "work",
      display: `${name}@example.org`,
    },
  ],
  active,
  groups: [],
  meta: { resourceType: "User" },
});

type Change = (
  read: Readonly<Record<string, Schema.Json>>,
  id: string,
  active: boolean
) => [method: string, body: Schema.JsonObject];

const senders: [string, Change][] = [
  [
    "an app from the catalogue, by PATCH",
    (_read, _id, active) => [
      "PATCH",
      operations({ op: "replace", value: { active } }),
    ],
  ],
  [
    "a custom app, by PUT like the guide's sample",
    (_read, id, active) => ["PUT", sample(id, "ann", active)],
  ],
  // The guide says that Okta changes what it read before and sends that.
  [
    "a custom app, by PUT with what it read",
    (read, _id, active) => ["PUT", { ...read, active }],
  ],
];

test.each(senders)(
  "taking a person off the app ends their access at once: %s",
  async (_name, change) => {
    await run(
      Effect.gen(function* leaving() {
        const { send, create, signIn, teamOf, verdict, refused, people } =
          yield* services;
        const ann = yield* create(users, person("ann"));
        const bob = yield* create(users, person("bob"));
        yield* create(groups, group("Blue Team", [ann, bob]));
        const annKeys = yield* signIn("ann");
        const bobKeys = yield* signIn("bob");
        const path = `${users}/${ann}`;
        const setActive = (active: boolean) =>
          Effect.gen(function* set() {
            const read = yield* send("GET", path);
            const [method, body] = change(read.body, ann, active);
            const reply = yield* send(method, path, body);
            assert.equal(reply.status, 200);
            assert.deepEqual(reply.body, { ...read.body, active });
          });

        // A change of the profile ends nothing, whichever app sends it.
        const profile = yield* send("PUT", path, sample(ann, "ann", true));
        assert.equal(profile.status, 200);
        const annRuns = yield* verdict(annKeys);
        const bobRuns = yield* verdict(bobKeys);
        assert.ok(annRuns._tag === "Team" && bobRuns._tag === "Team");
        const revision = yield* people.transact((tx) => tx.state.revision);

        yield* setActive(false);
        // The next check of a request that is still running, then new ones.
        assert.equal((yield* verdict(annKeys))._tag, "Denied");
        assert.equal(yield* teamOf(annKeys), undefined);
        assert.ok(yield* refused("ann"));
        // The request of somebody else goes on as the same one.
        const bobStill = yield* verdict(bobKeys);
        assert.ok(bobStill._tag === "Team");
        assert.equal(
          Redacted.value(bobStill.binding),
          Redacted.value(bobRuns.binding)
        );
        assert.equal(yield* teamOf(bobKeys), "blue");

        // Neither a repetition nor a later change of the profile lets her in.
        yield* setActive(false);
        const later = yield* send("PUT", path, sample(ann, "ann", false));
        assert.equal(later.status, 200);
        assert.ok(yield* refused("ann"));

        // Back on the app: Okta looks her up by name and finds the same person.
        const found = yield* send(
          "GET",
          `${users}?filter=userName%20eq%20%22ann%40example.org%22&startIndex=1&count=100`
        );
        matches(found.body, { totalResults: 1 });
        yield* setActive(true);
        assert.equal(yield* teamOf(annKeys), undefined);
        // Nor does a sign-in count that she began before she was taken off.
        const begun = people.transact((tx) =>
          login(tx, "subject-ann", revision)
        );
        assert.equal((yield* Effect.flip(begun)).status, 400);
        const again = yield* signIn("ann");
        assert.equal(yield* teamOf(again), "blue");
        assert.equal(yield* teamOf(annKeys), undefined);
        assert.equal(yield* teamOf(bobKeys), "blue");
      }).pipe(Effect.scoped)
    );
  }
);

test("a refused change of a person brings nobody back and throws nobody out", async () => {
  await run(
    Effect.gen(function* refusals() {
      const { send, create, signIn, teamOf, refused } = yield* services;
      const ann = yield* create(users, person("ann"));
      const bob = yield* create(users, person("bob"));
      yield* create(groups, group("Blue Team", [ann, bob]));
      const annKeys = yield* signIn("ann");
      const off = yield* send(
        "PUT",
        `${users}/${bob}`,
        sample(bob, "bob", false)
      );
      assert.equal(off.status, 200);
      const before = yield* snapshot;
      const { active: _active, ...silent } = sample(ann, "ann", true);
      const { userName: _userName, ...unnamed } = sample(ann, "ann", false);
      const leaves = sample(ann, "ann", false);
      const { id: _id, ...without } = leaves;
      const { externalId: _externalId, ...unknown } = person("eve");
      const cases: [string, string, string, Schema.JsonObject][] = [
        ["nothing about the status", "PUT", ann, silent],
        [
          "nothing about the status of somebody who left",
          "PUT",
          bob,
          { ...silent, id: bob, userName: "bob@example.org" },
        ],
        ["a null status", "PUT", ann, { ...silent, active: null }],
        ["a status as text", "PUT", ann, { ...silent, active: "false" }],
        ["a status in capitals", "PUT", ann, { ...silent, Active: false }],
        [
          "two statuses",
          "PUT",
          ann,
          { ...silent, active: true, Active: false },
        ],
        ["no user name", "PUT", ann, unnamed],
        [
          "another external ID",
          "PUT",
          ann,
          { ...leaves, externalId: "subject-eve" },
        ],
        [
          "somebody else's external ID",
          "PUT",
          ann,
          { ...leaves, externalId: "subject-bob" },
        ],
        ["a null external ID", "PUT", ann, { ...leaves, externalId: null }],
        ["an empty external ID", "PUT", ann, { ...leaves, externalId: "" }],
        [
          "an external ID in other letters",
          "PUT",
          ann,
          { ...leaves, externalID: "subject-eve" },
        ],
        ["somebody else's ID", "PUT", ann, { ...leaves, id: bob }],
        ["a null ID", "PUT", ann, { ...leaves, id: null }],
        ["an ID in capitals", "PUT", ann, { ...without, ID: bob }],
        [
          "another external ID beside the status",
          "PATCH",
          ann,
          operations({
            op: "replace",
            value: { active: false, externalId: "subject-eve" },
          }),
        ],
        [
          "removing the status",
          "PATCH",
          ann,
          operations({ op: "remove", path: "active" }),
        ],
        // Okta's password sync. Access keeps no passwords.
        [
          "a password",
          "PATCH",
          ann,
          operations({ op: "replace", value: { password: "placeholder" } }),
        ],
      ];
      for (const [name, method, id, body] of cases) {
        const reply = yield* send(method, `${users}/${id}`, body);
        assert.equal(reply.status, 400, name);
        assert.deepEqual(yield* snapshot, before, name);
      }
      // Nobody is created without the ID the issuer signs them in with.
      for (const body of [unknown, { ...unknown, externalID: "subject-eve" }]) {
        assert.equal((yield* send("POST", users, body)).status, 400);
      }
      assert.deepEqual(yield* snapshot, before);
      assert.equal(yield* teamOf(annKeys), "blue");
      assert.ok(yield* refused("bob"));
    }).pipe(Effect.scoped)
  );
});

test("a replacement without an external ID never hands a person's record to another account", async () => {
  await run(
    Effect.gen(function* recreated() {
      const { send, create, signIn, teamOf, refused } = yield* services;
      const ann = yield* create(users, person("ann"));
      yield* create(groups, group("Blue Team", [ann]));
      const path = `${users}/${ann}`;
      const left = yield* send("PUT", path, sample(ann, "ann", false));
      assert.equal(left.status, 200);
      // Her account is deleted and made anew under the same user name. The new
      // one has another ID at the issuer. Okta finds the old record by name.
      const back = { ...sample(ann, "ann", true), externalId: "subject-new" };
      assert.equal((yield* send("PUT", path, back)).status, 400);
      const unnamed = yield* send("PUT", path, sample(ann, "ann", true));
      matches(unnamed.body, { externalId: "subject-ann", active: true });
      assert.ok(yield* refused("new"));
      // Deleting the old record makes room for the new account.
      assert.equal((yield* send("DELETE", path)).status, 204);
      const next = yield* create(users, {
        ...person("ann"),
        externalId: "subject-new",
      });
      yield* create(groups, { ...group("G", [next]), externalId: "green-id" });
      const keys = yield* signIn("new");
      assert.equal(yield* teamOf(keys), "green");
      assert.ok(yield* refused("ann"));
    }).pipe(Effect.scoped)
  );
});
