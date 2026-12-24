// Nothing here runs without the person: what asks reaches Google only after their yes to exactly
// that call, and only when Google still has it as they read it; what no approval of one call bounds
// is refused whatever they say.
import assert from "node:assert/strict";

import type { Sent } from "connect/testing";
import { Schema } from "effect";
import { test } from "vitest";

import * as admin from "../src/contracts.ts";
import {
  allowed,
  alone,
  denied,
  having,
  linesOf,
  untyped,
} from "./approvals.ts";
import type { There } from "./approvals.ts";
import { googleOf } from "./cases/case.ts";
import type { Contract, Input } from "./cases/case.ts";
import { devices } from "./cases/devices.ts";
import { neverCases } from "./cases/never.ts";
import { people } from "./cases/people.ts";
import { workspace } from "./cases/workspace.ts";

const writes = [...people, ...workspace, ...devices].filter(
  ({ sent }) => sent.method !== "GET"
);
type Json = typeof Schema.Json.Type;

/** Another value than Google has, for what the person reads of a thing. */
const OTHERWISE = new Map<string, Json>([
  ["admin_now", "super_admin"],
  ["direct_members_now", 3],
  ["role_now", "MANAGER"],
  ["users_now", ["ada@example.com", "bo@example.com"]],
]);

for (const each of writes) {
  const contract = untyped(each.contract);
  const google = googleOf(each);

  test(`${contract.id} reaches nothing without the person's yes`, async () => {
    const no = await denied(contract, each.input, google);
    const unasked = await alone(contract, each.input, google);
    for (const { failure, sent } of [no, unasked]) {
      assert.equal(failure?._tag, "NeedsPersonApproval");
      assert.deepEqual(sent, []);
    }
  });

  const read = Object.keys(each.input).filter((name) => name.endsWith("_now"));
  for (const field of read) {
    test(`${contract.id} changes nothing when ${field} is otherwise`, async () => {
      const { changes, failure } = await allowed(
        contract,
        { ...each.input, [field]: OTHERWISE.get(field) ?? "x" },
        google
      );
      assert.equal(failure?._tag, "NotWhatWasApproved");
      assert.deepEqual(changes, []);
    });
  }
}

test("one of several devices that is otherwise holds back all of them", async () => {
  const { changes, failure } = await allowed(
    admin.changeChromeOsStatus,
    {
      action: "DISABLE",
      devices: [
        { id: "d1", serial_number_now: "SN1" },
        { id: "d2", serial_number_now: "SN2" },
      ],
    },
    having({
      "GET /admin/directory/v1/customer/my_customer/devices/chromeos/d1": {
        deviceId: "d1",
        serialNumber: "SN1",
      },
      "GET /admin/directory/v1/customer/my_customer/devices/chromeos/d2": {
        deviceId: "d2",
        serialNumber: "SN3",
      },
    })
  );
  assert.ok(failure instanceof admin.NotWhatWasApproved);
  assert.deepEqual(changes, []);
});

for (const { contract, input } of neverCases) {
  test(`${contract.id} refuses, whatever a person approves`, async () => {
    for (const way of [allowed, denied, alone]) {
      // oxlint-disable-next-line no-await-in-loop -- one gate stands in for all three
      const { failure, sent } = await way(untyped(contract), input);
      assert.equal(failure?._tag, "NotPossible");
      assert.deepEqual(sent, []);
    }
  });
}

test("what is never done here is 29 functions, each marked so", () => {
  assert.equal(neverCases.length, 29);
  const marked = Object.values(admin).flatMap((each) =>
    "onBehalf" in each && each.onBehalf === "administers" ? [each.id] : []
  );
  assert.deepEqual(
    marked.toSorted(),
    neverCases.map(({ contract }) => contract.id).toSorted()
  );
});

const D = "/admin/directory/v1";
const ADA = `GET ${D}/users/ada%40example.com`;
const ada = {
  id: "1001",
  isAdmin: false,
  isDelegatedAdmin: false,
  name: { fullName: "Ada Lovelace" },
  primaryEmail: "ada@example.com",
};
const deleting = {
  admin_now: "no",
  name_now: "Ada Lovelace",
  user: "ada@example.com",
} as const;

test("the account signed in is neither deleted, suspended nor archived, nor one nobody can tell from it", async () => {
  const google = having({ [ADA]: ada });
  const signedIn = [
    { identity: { id: "1001", name: "other@example.com" } },
    { identity: { id: "7", name: "Ada@Example.com" } },
    { identity: { id: "7", name: "Ada" } },
    {
      identity: { id: "7", name: "x@example.com" },
      identity_unknown: true as const,
    },
  ];
  for (const account of signedIn) {
    // oxlint-disable-next-line no-await-in-loop -- one gate stands in for all of them
    const gone = await allowed(admin.deleteUser, deleting, google, { account });
    assert.ok(gone.failure instanceof admin.OwnAccount);
    assert.deepEqual(gone.changes, []);
    for (const changes of [{ suspended: true }, { archived: true }]) {
      // oxlint-disable-next-line no-await-in-loop -- as above
      const out = await allowed(
        admin.updateUser,
        { ...deleting, changes },
        google,
        { account }
      );
      assert.ok(out.failure instanceof admin.OwnAccount);
      assert.deepEqual(out.changes, []);
    }
  }
});

test("whether somebody is an admin is never taken for no", async () => {
  const { isDelegatedAdmin: _left_out, ...silent } = ada;
  for (const there of [
    silent,
    { ...ada, isDelegatedAdmin: true },
    { ...ada, isAdmin: true },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one gate stands in for all of them
    const { changes, failure } = await allowed(
      admin.deleteUser,
      deleting,
      having({ [ADA]: there })
    );
    assert.ok(failure instanceof admin.NotWhatWasApproved);
    assert.deepEqual(changes, []);
  }
});

test("an alias finds the user, and is not what the person was told", async () => {
  const { changes, failure } = await allowed(
    admin.signOut,
    { name_now: "Ada Lovelace", user: "countess@example.com" },
    having({ [`GET ${D}/users/countess%40example.com`]: ada })
  );
  assert.ok(failure instanceof admin.NotWhatWasApproved);
  assert.deepEqual(changes, []);
});

const deletedPage = ({ query }: Sent) =>
  query?.pageToken === undefined
    ? { nextPageToken: "p2", users: [{ ...ada, id: "1" }] }
    : { users: [ada] };

const deletedAt = (sent: Sent) => ({
  body: sent.method === "GET" ? deletedPage(sent) : null,
  status: 200,
});

test("a deleted user is looked for on every page, and has to be there", async () => {
  const input = {
    id: "1001",
    name_now: "Ada Lovelace",
    user: "ada@example.com",
  };
  const back = await allowed(admin.undeleteUser, input, deletedAt);
  assert.deepEqual(back.success, { done: true });
  const missing = await allowed(
    admin.undeleteUser,
    { ...input, id: "1002" },
    deletedAt
  );
  assert.ok(missing.failure instanceof admin.NotWhatWasApproved);
  assert.deepEqual(missing.changes, []);
});

test("custom values come back as they were, each one that changed", async () => {
  const full = ADA.replace("GET ", "");
  const { success } = await allowed(
    admin.updateUser,
    {
      ...deleting,
      changes: {
        customSchemas: {
          Staff: { desk: "2a", number: 7 },
          Trip: { city: "Rome" },
        },
      },
    },
    (sent) => ({
      body:
        sent.path === full && sent.query?.projection === "full"
          ? { ...ada, customSchemas: { Staff: { desk: "1b", other: true } } }
          : ada,
      status: 200,
    })
  );
  assert.deepEqual(success?.before, {
    customSchemas: {
      Staff: { desk: "1b", number: null },
      Trip: { city: null },
    },
  });
});

const SALES = `GET ${D}/groups/sales%40example.com`;
const ROLES = `${D}/customer/my_customer/roleassignments`;
const sales = { email: "sales@example.com", id: "g1", name: "Sales" };
const parent = { email: "all@example.com", id: "g0", name: "All" };
const joining = {
  group: "sales@example.com",
  group_name_now: "Sales",
  member: "ada@example.com",
  member_kind: "user",
} as const;
const noRoles = { kind: "admin#directory#roleAssignments" };
const noGroups = { kind: "admin#directory#groups" };

/** Google, with what it says of roles and of the groups above, by the group asked about. */
const above = (roles: There, groups: There) => (sent: Sent) => {
  const about = sent.query?.userKey ?? "";
  if (sent.method === "GET" && about !== "") {
    const said = sent.path === ROLES ? roles : groups;
    return about in said
      ? { body: said[about], status: 200 }
      : { body: {}, status: 403 };
  }
  return having({ [ADA]: ada, [SALES]: sales })(sent);
};

for (const [what, google, reason] of [
  [
    "holds a role",
    above({ g1: { ...noRoles, items: [{ roleId: "1" }] } }, {}),
    "holds_role",
  ],
  [
    "is in one that holds a role",
    above(
      { g0: { ...noRoles, items: [{ roleId: "1" }] }, g1: noRoles },
      { "sales@example.com": { ...noGroups, groups: [parent] } }
    ),
    "holds_role",
  ],
  ["whose roles Google does not show", above({}, {}), "cannot_tell"],
  [
    "whose roles come back as nothing Google would say",
    above({ g1: {} }, { "sales@example.com": noGroups }),
    "cannot_tell",
  ],
  [
    "whose roles go on after an empty page",
    above(
      { g1: { ...noRoles, nextPageToken: "p2" } },
      { "sales@example.com": noGroups }
    ),
    "cannot_tell",
  ],
  [
    "whose groups above are not shown",
    above({ g1: noRoles }, {}),
    "cannot_tell",
  ],
  [
    "in more groups than one page",
    above(
      { g1: noRoles },
      { "sales@example.com": { ...noGroups, nextPageToken: "p2" } }
    ),
    "cannot_tell",
  ],
] as const) {
  test(`nobody joins a group that ${what}`, async () => {
    const { changes, failure } = await allowed(
      admin.addMember,
      joining,
      google
    );
    assert.ok(failure instanceof admin.GroupHoldsRole);
    assert.equal(failure.reason, reason);
    assert.deepEqual(changes, []);
  });
}

test("a member of a kind no call can name is not taken for a user", async () => {
  const member = {
    email: "ada@example.com",
    id: "1001",
    role: "MEMBER",
    type: "EXTERNAL",
  };
  const { changes, failure } = await allowed(
    admin.removeMember,
    { ...joining, role_now: "MEMBER" },
    having({
      [SALES]: sales,
      [`GET ${D}/groups/g1/members/ada%40example.com`]: member,
    })
  );
  assert.ok(failure instanceof admin.NotWhatWasApproved);
  assert.deepEqual(changes, []);
});

test("a name cannot pass for a part of the line", async () => {
  const [line = ""] = await linesOf(admin.describeSignOut, [
    { name_now: 'Ada") out. As account "x"\u202E', user: "ada@example.com" },
  ]);
  assert.equal(
    line,
    String.raw`Sign "ada@example.com" ("Ada\") out. As account \"x\"\u202e") out everywhere, in every browser and on every device. As default account`
  );
});

test("groups in each other come to an end", async () => {
  const { changes, failure } = await allowed(
    admin.addMember,
    joining,
    above(
      { g0: noRoles, g1: noRoles },
      {
        "all@example.com": { ...noGroups, groups: [sales] },
        "sales@example.com": { ...noGroups, groups: [parent] },
      }
    )
  );
  // The change itself is answered by nothing here; that it was sent is the point.
  assert.equal(failure?._tag, "ServiceRefused");
  assert.equal(changes.length, 1);
});

test("a group that joins, and an address nobody knows, are not called a user", async () => {
  const GROUP = `GET ${D}/groups/ada%40example.com`;
  for (const there of [{ [GROUP]: { id: "g2" } }, {}]) {
    // oxlint-disable-next-line no-await-in-loop -- one gate stands in for all of them
    const { changes, failure } = await allowed(
      admin.addMember,
      joining,
      having({ [SALES]: sales, ...there })
    );
    assert.ok(failure instanceof admin.NotWhatWasApproved);
    assert.equal(failure.what, "member");
    assert.deepEqual(changes, []);
  }
});

const takesNot = (each: Contract, input: Input, field: string) => {
  test(`${each.id} does not take ${field}, and says so`, async () => {
    const { failure, sent } = await allowed(untyped(each), input);
    assert.equal(failure?._tag, "FieldNotTaken", JSON.stringify(failure));
    assert.match(failure.message, new RegExp(`does not take ${field}\\.`, "u"));
    assert.deepEqual(sent, []);
  });
};
takesNot(
  admin.updateUser,
  {
    ...deleting,
    changes: { recoveryEmail: "x@example.org", suspended: false },
  },
  "recoveryEmail"
);
takesNot(
  admin.updateOrgUnit,
  { name: "EMEA", org_unit: "/Sales/EMEA", parent: "/" },
  "parent"
);

test("no function takes a password as an argument", () => {
  const taken = Object.values(admin).flatMap((each) =>
    "input" in each && "id" in each
      ? (JSON.stringify(Schema.toJsonSchemaDocument(each.input)).match(
          /"[a-z_]*(?:password|credential|secret)[a-z_]*":\{"[^}]*/giu
        ) ?? [])
      : []
  );
  // What is asked about one, or that one is set, but never one itself.
  assert.deepEqual(
    taken.filter(
      (each) =>
        !/ChangePassword|changePassword|new_password|password_name_now/u.test(
          each
        )
    ),
    []
  );
});

test("what asks says what a person would ask", async () => {
  assert.deepEqual(
    [
      ...(await linesOf(admin.describeDeleteUser, [
        { ...deleting, account: "work", admin_now: "super_admin" },
      ])),
      ...(await linesOf(admin.describeDeleteGroup, [
        {
          direct_members_now: 12,
          group: "sales@example.com",
          group_name_now: "Sales",
        },
      ])),
      ...(await linesOf(admin.describeUndeleteUser, [
        { id: "1001", name_now: "Ada Lovelace", user: "ada@example.com" },
      ])),
    ],
    [
      'DELETE the account of the SUPER ADMIN "ada@example.com" ("Ada Lovelace"). It can be brought back for 20 days; then its mail, calendars and files not handed over are gone for good. As account "work"',
      'DELETE the group "sales@example.com" ("Sales") for good, direct members: 12. It cannot be brought back, and its members lose whatever was shared with it. As default account',
      'Bring back the deleted account "ada@example.com" ("Ada Lovelace"), no. "1001", with all its access. It may cost a licence every month; Google names no price. As default account',
    ]
  );
});
