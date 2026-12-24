// Contact groups against a stand-in for connect answering in Google's documented shapes.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  Changed,
  createGroup,
  deleteGroup,
  getGroup,
  getGroups,
  listGroups,
  modifyMembers,
  updateGroup,
} from "../src/contracts.ts";
import { functions } from "./support.ts";

const friends = {
  etag: "g1",
  formattedName: "Friends",
  groupType: "USER_CONTACT_GROUP",
  memberCount: 2,
  memberResourceNames: ["people/c1", "people/c2"],
  metadata: { updateTime: "2026-12-01T00:00:00Z" },
  name: "Friends",
  resourceName: "contactGroups/a1",
};
const starred = {
  etag: "s1",
  formattedName: "Starred",
  groupType: "SYSTEM_CONTACT_GROUP",
  memberCount: 0,
  name: "starred",
  resourceName: "contactGroups/starred",
};

test("listing groups names system and user groups as people see them", async () => {
  const { run, sent } = withConnect(functions(), {
    body: { contactGroups: [friends, starred], totalItems: 2 },
    status: 200,
  });
  const result = await run(call(listGroups, { limit: 5 }));
  assert.deepEqual(sent[0]?.query, {
    groupFields: "groupType,memberCount,metadata,name",
    pageSize: "5",
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.groups, [
    {
      etag: "g1",
      member_count: 2,
      name: "Friends",
      resource_name: "contactGroups/a1",
      type: "user",
      updated_at: "2026-12-01T00:00:00Z",
    },
    {
      etag: "s1",
      member_count: 0,
      name: "Starred",
      resource_name: "contactGroups/starred",
      type: "system",
      updated_at: null,
    },
  ]);
  assert.equal(result.success.total, 2);
});

test("reading a group asks for its members, and many groups list the unknown ones as missing", async () => {
  const { run, sent } = withConnect(functions(), (asked) =>
    asked.path === "/v1/contactGroups/a1"
      ? { body: friends, status: 200 }
      : {
          body: { error: { code: 404, message: "Contact group not found." } },
          status: 404,
        }
  );
  const one = await run(
    call(getGroup, { members_limit: 10, resource_name: "contactGroups/a1" })
  );
  const many = await run(
    call(getGroups, {
      resource_names: ["contactGroups/a1", "contactGroups/zz"],
    })
  );
  assert.deepEqual(sent[0]?.query, {
    groupFields: "groupType,memberCount,metadata,name",
    maxMembers: "10",
  });
  assert.ok(one._tag === "Success" && many._tag === "Success");
  assert.deepEqual(one.success.members, ["people/c1", "people/c2"]);
  assert.deepEqual(
    many.success.groups.map((each) => each.resource_name),
    ["contactGroups/a1"]
  );
  assert.deepEqual(many.success.missing, [
    {
      reason: "Google Contacts answered HTTP 404: has nothing there",
      resource_name: "contactGroups/zz",
    },
  ]);
});

test("creating, renaming and deleting a group", async () => {
  const { run, sent } = withConnect(functions(), (asked) => ({
    body:
      asked.method === "DELETE"
        ? {}
        : {
            ...friends,
            name: asked.method === "PUT" ? "Close friends" : "Friends",
          },
    status: 200,
  }));
  const created = await run(call(createGroup, { name: "Friends" }));
  const renamed = await run(
    call(updateGroup, {
      etag: "g1",
      name: "Close friends",
      resource_name: "contactGroups/a1",
    })
  );
  const deleted = await run(
    call(deleteGroup, {
      delete_contacts: true,
      resource_name: "contactGroups/a1",
    })
  );
  assert.ok(
    created._tag === "Success" &&
      renamed._tag === "Success" &&
      deleted._tag === "Success"
  );
  assert.equal(renamed.success.before.name, "Friends");
  assert.deepEqual(sent[0]?.body, {
    contactGroup: { name: "Friends" },
    readGroupFields: "groupType,metadata,name",
  });
  assert.deepEqual(
    sent.slice(1).map((each) => `${each.method} ${each.path}`),
    [
      "GET /v1/contactGroups/a1",
      "PUT /v1/contactGroups/a1",
      "DELETE /v1/contactGroups/a1",
    ]
  );
  assert.deepEqual(sent[2]?.body, {
    contactGroup: {
      etag: "g1",
      name: "Close friends",
      resourceName: "contactGroups/a1",
    },
    readGroupFields: "groupType,memberCount,metadata,name",
    updateGroupFields: "name",
  });
  assert.deepEqual(sent[3]?.query, { deleteContacts: "true" });
});

test("renaming with a stale etag writes nothing and fails with Changed", async () => {
  const { run, sent } = withConnect(functions(), {
    body: { ...friends, etag: "g2" },
    status: 200,
  });
  const result = await run(
    call(updateGroup, {
      etag: "g1",
      name: "Late",
      resource_name: "contactGroups/a1",
    })
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof Changed);
  assert.deepEqual(
    sent.map((each) => each.method),
    ["GET"]
  );
});

test("adding and removing members reports who could not be removed or found", async () => {
  const { run, sent } = withConnect(functions(), (asked) => ({
    body:
      asked.method === "GET"
        ? {
            memberCount: 2,
            memberResourceNames: ["people/c1", "people/c3"],
            resourceName: "contactGroups/myContacts",
          }
        : {
            canNotRemoveLastContactGroupResourceNames: ["people/c3"],
            notFoundResourceNames: ["people/c9"],
          },
    status: 200,
  }));
  const result = await run(
    call(modifyMembers, {
      add: ["people/c1", "people/c9"],
      group: "contactGroups/myContacts",
      remove: ["people/c3"],
    })
  );
  assert.deepEqual(sent[1], {
    body: {
      resourceNamesToAdd: ["people/c1", "people/c9"],
      resourceNamesToRemove: ["people/c3"],
    },
    method: "POST",
    path: "/v1/contactGroups/myContacts/members:modify",
    service: "google-contacts",
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    kept: ["people/c3"],
    not_found: ["people/c9"],
    were_in: ["people/c1", "people/c3"],
  });
});

test("who was in a group is not said when Google does not give every member, or how many", async () => {
  const some = {
    memberResourceNames: ["people/c1"],
    resourceName: "contactGroups/a1",
  };
  for (const body of [{ ...some, memberCount: 2 }, some]) {
    const { run } = withConnect(functions(), { body, status: 200 });
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const result = await run(
      call(modifyMembers, { add: ["people/c1"], group: "contactGroups/a1" })
    );
    assert.ok(result._tag === "Success");
    assert.equal(result.success.were_in, null);
  }
});

test("group names that would leave the group's address are refused before anything is sent", async () => {
  const { run, sent } = withConnect(functions(), { body: {}, status: 200 });
  const results = await Promise.all([
    run(call(getGroup, { resource_name: "contactGroups/../people/me" })),
    run(
      call(deleteGroup, { resource_name: "contactGroups/a1/members:modify" })
    ),
    run(call(modifyMembers, { add: ["people/me"], group: "contactGroups/a1" })),
  ]);
  assert.deepEqual(
    results.map((each) => each._tag),
    ["Failure", "Failure", "Failure"]
  );
  assert.deepEqual(sent, []);
});
