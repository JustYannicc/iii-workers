// The functions on a test worker with a stand-in for connect: what they ask connect to send, and
// what they make of the Directory API's documented answers. No engine, no connect, no Google.
import assert from "node:assert/strict";

import { refusedWith, withConnect } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  getGroup,
  getUser,
  listGroups,
  listMembers,
  listUsers,
  ServiceRefused,
} from "../src/contracts.ts";
import { served } from "../src/served.ts";

const functions = served;

test("listing users asks for the signed-in admin's own Workspace and shapes each user", async () => {
  const { run, sent } = withConnect(functions, {
    body: {
      kind: "admin#directory#users",
      nextPageToken: "p2",
      users: [
        {
          creationTime: "2024-01-02T03:04:05.000Z",
          id: "1001",
          isAdmin: true,
          lastLoginTime: "1970-01-01T00:00:00.000Z",
          name: {
            familyName: "Lovelace",
            fullName: "Ada Lovelace",
            givenName: "Ada",
          },
          orgUnitPath: "/",
          primaryEmail: "ada@example.com",
          suspended: false,
        },
      ],
    },
    status: 200,
  });
  const result = await run(
    call(listUsers, { account: "admin", limit: 10, query: "isSuspended=false" })
  );
  assert.deepEqual(sent, [
    {
      account: "admin",
      method: "GET",
      path: "/admin/directory/v1/users",
      query: {
        customer: "my_customer",
        maxResults: "10",
        orderBy: "givenName",
        query: "isSuspended=false",
      },
      service: "google-admin",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    next_page_token: "p2",
    users: [
      {
        created_at: "2024-01-02T03:04:05.000Z",
        email: "ada@example.com",
        id: "1001",
        is_admin: true,
        is_delegated_admin: null,
        last_login_at: null,
        name: "Ada Lovelace",
        org_unit: "/",
        suspended: false,
      },
    ],
  });
});

test("a Workspace with no users answers an empty last page", async () => {
  const { run } = withConnect(functions, { body: {}, status: 200 });
  const result = await run(call(listUsers, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { next_page_token: null, users: [] });
});

test("a user named by email address is escaped into the path, and what Google leaves out is not taken for no", async () => {
  const { run, sent } = withConnect(functions, {
    body: { id: "1001", primaryEmail: "ada+x@example.com" },
    status: 200,
  });
  const result = await run(call(getUser, { user: "ada+x@example.com" }));
  assert.equal(
    sent[0]?.path,
    "/admin/directory/v1/users/ada%2Bx%40example.com"
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.is_admin, null);
});

test("a key that could leave its path never reaches connect", async () => {
  const tried = await Promise.all(
    ["../groups", "..", "."].map(async (user) => {
      const { run, sent } = withConnect(functions, { body: {}, status: 200 });
      const result = await run(call(getUser, { user }));
      return { result, sent, user };
    })
  );
  for (const { result, sent, user } of tried) {
    assert.ok(
      result._tag === "Failure" &&
        result.failure._tag === "CallFailed" &&
        result.failure.code === "invalid_input",
      user
    );
    assert.deepEqual(sent, [], user);
  }
});

test("an address with an apostrophe is a valid key", async () => {
  const { run, sent } = withConnect(functions, {
    body: { id: "1003", primaryEmail: "o'brien@example.com" },
    status: 200,
  });
  const result = await run(call(getUser, { user: "o'brien@example.com" }));
  assert.ok(result._tag === "Success");
  assert.equal(
    sent[0]?.path,
    "/admin/directory/v1/users/o'brien%40example.com"
  );
});

test("a group is read by key, and its member count arrives as a number", async () => {
  const { run, sent } = withConnect(functions, {
    body: { directMembersCount: "3", email: "ops@example.com", id: "g2" },
    status: 200,
  });
  const result = await run(call(getGroup, { group: "g2" }));
  assert.equal(sent[0]?.path, "/admin/directory/v1/groups/g2");
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    description: null,
    direct_members: 3,
    email: "ops@example.com",
    id: "g2",
    name: null,
  });
});

test("the next page is asked for with Google's page token", async () => {
  const { run, sent } = withConnect(functions, { body: {}, status: 200 });
  await run(call(listMembers, { group: "g2", page_token: "p3" }));
  assert.equal(sent[0]?.query?.pageToken, "p3");
});

test("a user's groups cannot be searched, so user and query together are refused", async () => {
  const { run, sent } = withConnect(functions, { body: {}, status: 200 });
  const result = await run(
    call(listGroups, { query: "name:Sales*", user: "ada@example.com" })
  );
  assert.ok(result._tag === "Failure");
  assert.deepEqual(sent, []);
});

test("a member without a role is an answer this worker cannot read, not a guessed member", async () => {
  const { run } = withConnect(functions, {
    body: { members: [{ email: "ada@example.com", id: "1001", type: "USER" }] },
    status: 200,
  });
  const result = await run(call(listMembers, { group: "g2" }));
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "UnexpectedAnswer"
  );
});

test("a user's groups are asked by user, not for the whole Workspace", async () => {
  const { run, sent } = withConnect(functions, {
    body: {
      groups: [
        {
          description: "Everyone in sales",
          directMembersCount: "12",
          email: "sales@example.com",
          id: "g1",
          name: "Sales",
        },
      ],
    },
    status: 200,
  });
  const result = await run(call(listGroups, { user: "ada@example.com" }));
  assert.deepEqual(sent[0]?.query, {
    maxResults: "100",
    userKey: "ada@example.com",
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.groups[0], {
    description: "Everyone in sales",
    direct_members: 12,
    email: "sales@example.com",
    id: "g1",
    name: "Sales",
  });
});

test("members can be filtered by role, sent as Google's comma list", async () => {
  const { run, sent } = withConnect(functions, {
    body: {
      members: [
        {
          email: "ada@example.com",
          id: "1001",
          role: "OWNER",
          status: "ACTIVE",
          type: "USER",
        },
      ],
    },
    status: 200,
  });
  const result = await run(
    call(listMembers, {
      group: "sales@example.com",
      roles: ["OWNER", "MANAGER"],
    })
  );
  assert.equal(
    sent[0]?.path,
    "/admin/directory/v1/groups/sales%40example.com/members"
  );
  assert.equal(sent[0]?.query?.roles, "OWNER,MANAGER");
  assert.ok(result._tag === "Success");
  assert.equal(result.success.members[0]?.role, "OWNER");
});

test("an account that does not administer a Workspace gets Google's refusal, by its status and code", async () => {
  const { run } = withConnect(functions, {
    body: {
      error: {
        code: 403,
        message: "Not Authorized to access this resource/api",
        status: "PERMISSION_DENIED",
      },
    },
    status: 403,
  });
  const result = await run(call(listUsers, {}));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.deepEqual(refusedWith(result.failure), {
    code: "PERMISSION_DENIED",
    status: 403,
  });
  assert.ok(!result.failure.message.includes("Not Authorized"));
});
