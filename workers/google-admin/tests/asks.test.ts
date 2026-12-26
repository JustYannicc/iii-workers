// Nothing here runs without the person: what asks reaches Google only after their yes to exactly
// that call, and only when Google still has it as they read it; what no approval of one call bounds
// is refused whatever they say.
import assert from "node:assert/strict";

import type { Sent } from "connect/testing";
import { Schema } from "effect";
import { test } from "vitest";

import * as admin from "../src/contracts.ts";
import { OrgUnitPlace } from "../src/org-units.ts";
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

test("what is never done here is 26 functions, each marked so", () => {
  assert.equal(neverCases.length, 26);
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
    // oxlint-disable-next-line no-await-in-loop -- as above
    const suspended = await allowed(
      admin.updateUser,
      { ...deleting, changes: { suspended: true } },
      google,
      { account }
    );
    // oxlint-disable-next-line no-await-in-loop -- as above
    const archived = await allowed(
      admin.setArchived,
      { ...deleting, archived: true },
      google,
      { account }
    );
    for (const { changes, failure } of [suspended, archived]) {
      assert.ok(failure instanceof admin.OwnAccount);
      assert.deepEqual(changes, []);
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
  const input = { ...deleting, id: "1001" };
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

test("whether a deleted user was an admin is told as Google says it, or that it does not", async () => {
  const { isAdmin: _admin, isDelegatedAdmin: _delegated, ...silent } = ada;
  const input = { ...deleting, id: "1001" };
  for (const [there, admin_now] of [
    [silent, "no"],
    [{ ...ada, isAdmin: true }, "no"],
    [{ ...ada, isAdmin: true }, null],
    [ada, null],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one gate stands in for all of them
    const { changes, failure } = await allowed(
      admin.undeleteUser,
      { ...input, admin_now },
      having({ [`GET ${D}/users`]: { users: [there] } })
    );
    assert.ok(failure instanceof admin.NotWhatWasApproved);
    assert.deepEqual(changes, []);
  }
  const back = await allowed(
    admin.undeleteUser,
    { ...input, admin_now: null },
    having({
      [`GET ${D}/users`]: { users: [silent] },
      [`POST ${D}/users/1001/undelete`]: null,
    })
  );
  assert.deepEqual(back.success, { done: true });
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
    String.raw`Sign "ada@example.com" ("Ada\") out. As account \"x\"\u202e") out of every browser and device. Google says apps such as Gmail and Drive for desktop can stay signed in. As default account`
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

const supportAt = (owner: string) => `GET ${D}/${owner}/support%40example.com`;

test("an alias is not added as if it were the person's or the group's own address", async () => {
  const member = "support@example.com";
  for (const [there, member_kind] of [
    [{ [supportAt("users")]: ada }, "user"],
    [{ [supportAt("users")]: ada }, "outside"],
    [{ [supportAt("groups")]: parent }, "group"],
    [{ [supportAt("groups")]: parent }, "outside"],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one gate stands in for all of them
    const { changes, failure } = await allowed(
      admin.addMember,
      { ...joining, member, member_kind },
      having({ [SALES]: sales, ...there })
    );
    assert.ok(failure instanceof admin.NotWhatWasApproved);
    assert.equal(failure.what, "member");
    assert.deepEqual(changes, []);
  }
});

test("a phone that synced since is not wiped", async () => {
  const M1 = `${D}/customer/my_customer/devices/mobile/m1`;
  const phone = {
    email: ["ada@example.com"],
    lastSync: "2026-12-21T08:00:00.000Z",
    model: "Pixel 9",
    resourceId: "m1",
  };
  const input = {
    device: "m1",
    model_now: "Pixel 9",
    users_now: ["ada@example.com"],
    what: "work_account",
  } as const;
  const google = having({ [`GET ${M1}`]: phone, [`POST ${M1}/action`]: null });
  const earlier = await allowed(
    admin.wipeMobile,
    { ...input, last_sync_now: "2026-12-20T17:30:04.325Z" },
    google
  );
  assert.ok(earlier.failure instanceof admin.NotWhatWasApproved);
  assert.deepEqual(earlier.changes, []);
  const wiped = await allowed(
    admin.wipeMobile,
    { ...input, last_sync_now: phone.lastSync },
    google
  );
  assert.deepEqual(
    wiped.changes.map(({ body }) => body),
    [{ action: "admin_account_wipe" }]
  );
});

test("an org unit goes by its path wherever a person approves it, and may be the top one", () => {
  const path = Schema.is(OrgUnitPlace);
  for (const place of ["/", "/Sales", "/Sales/EMEA draft"]) {
    assert.ok(path(place), place);
  }
  for (const place of [
    "id:03ph8a2z1",
    "03ph8a2z1",
    "Sales",
    "/Sales/",
    "//",
    "/..",
    "/a\n/..",
    "",
  ]) {
    assert.ok(!path(place), place);
  }
  const unit = "id:03ph8a2z1enx4lx";
  const device = { id: "d1", serial_number_now: "SN1" };
  const name = { familyName: "Lovelace", givenName: "Ada" };
  for (const [contract, input] of [
    [admin.moveChromeOs, { devices: [device], org_unit: unit }],
    [
      admin.updateChromeOs,
      {
        changes: { orgUnitPath: unit },
        device: "d1",
        serial_number_now: "SN1",
      },
    ],
    [admin.updateUser, { ...deleting, changes: { orgUnitPath: unit } }],
    [
      admin.createUser,
      { user: { name, orgUnitPath: unit, primaryEmail: "ada@example.com" } },
    ],
    [admin.undeleteUser, { ...deleting, id: "1001", org_unit: unit }],
    [admin.createOrgUnit, { name: "EMEA", parent: unit }],
    [admin.updateOrgUnit, { name: "EMEA", org_unit: unit }],
    [admin.deleteOrgUnit, { org_unit: unit }],
  ] as const) {
    assert.throws(
      () => Schema.decodeUnknownSync(contract.input)(input),
      /cannot read an id/u,
      contract.id
    );
  }
});

test("the contact address is changed only from the one the person read, which has to be said", async () => {
  const CUSTOMER = `${D}/customers/my_customer`;
  const google = having({
    [`GET ${CUSTOMER}`]: {
      alternateEmail: "hq@example.org",
      customerDomain: "example.com",
      id: "C01abc",
    },
  });
  const input = {
    changes: { alternateEmail: "it@example.org" },
    domain_now: "example.com",
  };
  for (const contact_now of ["old@example.org", null]) {
    // oxlint-disable-next-line no-await-in-loop -- one gate stands in for both
    const { changes, failure } = await allowed(
      admin.updateCustomer,
      { ...input, contact_now },
      google
    );
    assert.ok(failure instanceof admin.NotWhatWasApproved);
    assert.equal(failure.what, "organization");
    assert.deepEqual(changes, []);
  }
  const isTaken = Schema.is(admin.updateCustomer.input);
  assert.ok(!isTaken(input));
  assert.ok(isTaken({ ...input, contact_now: null }));
  assert.ok(
    !isTaken({ ...input, changes: { language: "de" }, contact_now: null })
  );
});

test("the reads take an org unit by its id too, as Google does", () => {
  for (const org_unit of ["id:03ph8a2z1enx4lx", "/Sales", "/"]) {
    assert.ok(Schema.is(admin.listChromeOs.input)({ org_unit }));
    assert.ok(Schema.is(admin.countChromeOs.input)({ org_unit }));
  }
});

const takesNot = (
  each: Contract,
  input: Input,
  field: string,
  then = "Leave it out"
) => {
  test(`${each.id} does not take ${field}, and says so`, async () => {
    const { failure, sent } = await allowed(untyped(each), input);
    assert.equal(failure?._tag, "FieldNotTaken", JSON.stringify(failure));
    assert.match(
      failure.message,
      new RegExp(`does not take ${field}\\. ${then}`, "u")
    );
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

const ARCHIVING = "google-admin::users::set-archived does that";
takesNot(
  admin.updateUser,
  { ...deleting, changes: { archived: true, suspended: false } },
  "archived",
  ARCHIVING
);
takesNot(
  admin.createUser,
  {
    user: {
      archived: true,
      name: { familyName: "Lovelace", givenName: "Ada" },
      primaryEmail: "ada@example.com",
    },
  },
  "archived",
  ARCHIVING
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

test("a line says what Google's help says happens to the person", async () => {
  const name = { familyName: "King", givenName: "Ada" };
  const [suspended = "", moved = "", renamed = "", elsewhere = ""] =
    await linesOf(admin.describeUpdateUser, [
      { ...deleting, changes: { suspended: true } },
      { ...deleting, changes: { primaryEmail: "ada.king@example.com" } },
      { ...deleting, changes: { name } },
      { ...deleting, changes: { orgUnitPath: "/Sales" } },
    ]);
  assert.match(renamed, /"King"; Google says they LOSE their ChromeOS/u);
  assert.match(elsewhere, /maybe another licence at another price/u);
  assert.match(suspended, /no new mail or invitations.*costs the same/u);
  assert.match(moved, /to sign in with.*stays an alias.*LOSE their ChromeOS/u);
  const [listed = ""] = await linesOf(admin.describeDeleteMobile, [
    { device: "m1", model_now: "Pixel 9", users_now: ["ada@example.com"] },
  ]);
  assert.equal(
    listed,
    'Take the mobile device "Pixel 9" ("m1") of "ada@example.com" off the list: the work data on it STAYS, no more comes until a new sign-in. On some iPhones the work account, its data and apps are DELETED. As default account'
  );
});

const reachedBy = (recoveryPhone: string) => ({
  user: {
    name: { familyName: "Lovelace", givenName: "Ada" },
    primaryEmail: "ada@example.com",
    recoveryPhone,
  },
});

test("an org unit's name has no slash, which Google would change", () => {
  const calling = { name: "R/D", org_unit: "/Sales", parent: "/" };
  for (const each of [admin.createOrgUnit, admin.updateOrgUnit]) {
    assert.throws(
      () => Schema.decodeUnknownSync(each.input)(calling),
      /no slash/u,
      each.id
    );
  }
});

test("a recovery phone is a phone number, which no address can pass for", () => {
  const isTaken = Schema.is(admin.createUser.input);
  assert.ok(isTaken(reachedBy("+15555550100")));
  for (const other of ["b@example.org", "5555550100", "+1 555 555 0100", "+"]) {
    assert.ok(!isTaken(reachedBy(other)), other);
  }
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
        { ...deleting, id: "1001" },
        { ...deleting, admin_now: null, id: "1001" },
      ])),
      ...(await linesOf(admin.describeSetArchived, [
        { ...deleting, archived: true },
        { ...deleting, archived: false },
      ])),
      ...(await linesOf(admin.describeInvalidateVerificationCodes, [
        { name_now: "Ada Lovelace", user: "ada@example.com" },
      ])),
      ...(await linesOf(admin.describeUpdateCustomer, [
        {
          changes: { alternateEmail: "it@example.org" },
          contact_now: "hq@example.org",
          domain_now: "example.com",
        },
        {
          changes: { alternateEmail: "information.technology@example.org" },
          contact_now: "headquarters.office@example.org",
          domain_now: "montgomery.example.com",
        },
      ])),
      ...(await linesOf(admin.describeWipeMobile, [
        {
          device: "m1",
          last_sync_now: "2026-12-20T17:30:04.325Z",
          model_now: "Pixel 9",
          users_now: ["ada@example.com"],
          what: "device",
        },
      ])),
    ],
    [
      'DELETE the account of the SUPER ADMIN "ada@example.com" ("Ada Lovelace"): they lose it at once. It can be brought back for 20 days; then its mail, files and calendars, shared ones too, are gone for good unless handed over before. As account "work"',
      'DELETE the group "sales@example.com" ("Sales") for good, direct members: 12. It cannot be brought back, mail to it is not delivered, and its members lose whatever was shared with it. As default account',
      'Bring back the deleted account of "ada@example.com" ("Ada Lovelace"), no. "1001", in an org unit Google picks, with its data and access, maybe suspended. It needs a free licence, which may cost money every month. As default account',
      'Restore deleted "ada@example.com" ("Ada Lovelace"), no. "1001", in an org unit Google picks, with data and access, maybe suspended, maybe an ADMIN. Needs a free licence, may cost money monthly. As default account',
      'ARCHIVE the account of "ada@example.com" ("Ada Lovelace"): they cannot sign in and get no new mail. It takes an Archived User licence, which on a flexible plan COSTS MONEY every month from then on. As default account',
      'Bring the account of "ada@example.com" ("Ada Lovelace") back from the archive, as it was before, suspended if it was. It needs a free licence of their edition, then assigned by hand, which may cost money every month. As default account',
      'Make every backup code of "ada@example.com" ("Ada Lovelace") stop working FOR GOOD: nobody can sign in with one again, and they need new ones. As default account',
      'Change the organization "example.com": the CONTACT ADDRESS OF THE WHOLE WORKSPACE, where bills and Support\'s messages go, from "hq@example.org" to "it@example.org"; Google may ask for it to prove who runs the organization. As default account',
      'Change the organization "montgomery.example.com": CONTACT ADDRESS OF THE WHOLE WORKSPACE (bills, Support\'s messages, proof of who runs it) from "headquarters.office@example.org" to "information.technology@example.org". As default account',
      'WIPE the mobile device "Pixel 9" ("m1") of "ada@example.com", last seen "2026-12-20T17:30:04.325Z": ERASES EVERYTHING ON IT, PERSONAL TOO, for good. As default account',
    ]
  );
});

const printerAt = async (uri: string) => {
  const [line = ""] = await linesOf(admin.describeCreatePrinter, [
    { printer: { displayName: "Floor 2", uri } },
  ]);
  return line;
};

test("where people's documents go is said with what is odd about the address", async () => {
  assert.match(
    await printerAt("ipp://ex\u0430mple.com:631"),
    /at "ipp:\/\/ex\u0430mple\.com:631" \(CYRILLIC \u0430\)/u
  );
  assert.match(
    await printerAt("ipp://example.com:631"),
    /at "ipp:\/\/example\.com:631"[^(]/u
  );
});
