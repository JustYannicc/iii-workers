// What runs without asking can be undone: what a change hands back sets the contact as it was,
// and what Google could not put back is refused before anything is changed.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  modifyMembers,
  NoWayBack,
  updatePeople,
  updatePerson,
} from "../src/contracts.ts";
import { functions } from "./support.ts";

const HOME = { type: "home", value: "+1 555 0100" };
const WORK = { type: "work", value: "+1 555 0101" };
const MAIN = { metadata: { sourcePrimary: true } };
const SOURCE = { source: { id: "1", type: "CONTACT" } };

type Json = typeof Schema.Json.Type;
const answered = (body: Json): Answer => ({ body, status: 200 });
const isRead = ({ method }: Sent) => method === "GET";

/** The phone numbers a change sends. */
const phonesIn = Schema.decodeUnknownSync(
  Schema.Struct({ phoneNumbers: Schema.Array(Schema.Json) })
);

const contact = (more: Readonly<Record<string, Json>>) => ({
  metadata: { sources: [{ etag: "e1", id: "1", type: "CONTACT" }] },
  resourceName: "people/c7",
  ...more,
});

test("the main number is the main one again, though Google turns the order round", async () => {
  const phones = [
    { ...HOME, metadata: { ...SOURCE, primary: true } },
    { ...WORK, metadata: { ...SOURCE, sourcePrimary: true } },
  ];
  const { run, sent } = withConnect(
    functions(),
    answered(contact({ phoneNumbers: phones }))
  );
  const changed = await run(
    call(updatePerson, {
      phones: [{ main: false, type: null, value: "+1 555 0199" }],
      resource_name: "people/c7",
    })
  );
  assert.ok(changed._tag === "Success", JSON.stringify(changed));
  assert.deepEqual(changed.success.before, {
    phones: [
      { ...HOME, main: false },
      { ...WORK, main: true },
    ],
  });
  await run(
    call(updatePerson, {
      ...changed.success.before,
      resource_name: "people/c7",
    })
  );
  assert.deepEqual(phonesIn(sent.at(-1)?.body).phoneNumbers, [
    HOME,
    { ...WORK, ...MAIN },
  ]);
});

test("two main ones of a field are refused before anything is read", async () => {
  const { run, sent } = withConnect(functions(), answered({}));
  const result = await run(
    call(updatePerson, {
      nicknames: [
        { main: true, value: "Ace" },
        { main: true, value: "Countess" },
      ],
      resource_name: "people/c7",
    })
  );
  assert.equal(result._tag, "Failure");
  assert.deepEqual(sent, []);
});

const SYSTEM = "SYSTEM_CONTACT_GROUP";
const TYPES = new Map([
  ["a1", "USER_CONTACT_GROUP"],
  ["friends", SYSTEM],
  ["myContacts", SYSTEM],
  ["starred", SYSTEM],
]);

/** Contacts in every group there is. */
const grouped = (asked: Sent) => {
  const group = /^\/v1\/contactGroups\/(?<id>\w+)$/u.exec(asked.path)?.groups
    ?.id;
  if (group !== undefined) {
    return answered({
      groupType: TYPES.get(group) ?? "GROUP_TYPE_UNSPECIFIED",
      memberCount: 1,
      memberResourceNames: ["people/c7"],
      resourceName: `contactGroups/${group}`,
    });
  }
  return answered(
    contact({
      memberships: [...TYPES.keys()].map((id) => ({
        contactGroupMembership: {
          contactGroupResourceName: `contactGroups/${id}`,
        },
      })),
    })
  );
};

test("a contact is taken out only of a group it can be put back into", async () => {
  for (const [id, isRefused] of [
    ["a1", false],
    ["friends", true],
    ["myContacts", false],
    ["starred", false],
    ["unheard", true],
  ] as const) {
    const { run, sent } = withConnect(functions(), grouped);
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const result = await run(
      call(modifyMembers, {
        group: `contactGroups/${id}`,
        remove: ["people/c7"],
      })
    );
    assert.equal(
      result._tag === "Failure" && result.failure instanceof NoWayBack,
      isRefused,
      id
    );
    assert.equal(
      sent.filter((each) => !isRead(each)).length,
      isRefused ? 0 : 1
    );
  }
});

test("labels leave out no group the contact could not be put back into", async () => {
  const kept = ["contactGroups/myContacts", "contactGroups/friends"];
  for (const [labels, isRefused] of [
    [kept, false],
    [kept.slice(0, 1), true],
  ] as const) {
    const change = { labels, resource_name: "people/c7" };
    const one = withConnect(functions(), grouped);
    const many = withConnect(functions(), grouped);
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const results = await Promise.all([
      one.run(call(updatePerson, change)),
      many.run(call(updatePeople, { contacts: [change] })),
    ]);
    for (const result of results) {
      assert.equal(
        result._tag === "Failure" && result.failure instanceof NoWayBack,
        isRefused,
        JSON.stringify(result)
      );
    }
    for (const { sent } of [one, many]) {
      assert.equal(
        sent.filter((each) => !isRead(each)).length,
        isRefused ? 0 : 1
      );
    }
  }
});

test("of several contacts, the refused are named and those nobody knows of too", async () => {
  const { run } = withConnect(functions(), (asked) =>
    isRead(asked)
      ? answered({
          ...contact({}),
          resourceName: asked.path.replace("/v1/", ""),
        })
      : answered({
          updateResult: {
            "people/c1": {
              person: { ...contact({}), resourceName: "people/c1" },
            },
            "people/c2": { status: { code: 9, message: "Etag." } },
            "people/c3": { status: { code: 13, message: "Internal." } },
          },
        })
  );
  const result = await run(
    call(updatePeople, {
      contacts: ["1", "2", "3", "4"].map((id) => ({
        notes: "Hi",
        resource_name: `people/c${id}`,
      })),
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.refused, [
    { code: 9, resource_name: "people/c2" },
  ]);
  assert.deepEqual(result.success.unknown, ["people/c3", "people/c4"]);
  assert.deepEqual(
    result.success.before.map((each) => each.resource_name),
    ["people/c1", "people/c3", "people/c4"]
  );
  assert.deepEqual(
    result.success.people.map((each) => each.resource_name),
    ["people/c1"]
  );
});
