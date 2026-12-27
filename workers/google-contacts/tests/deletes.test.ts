// What this worker cannot give back goes only once the person approved exactly that, and only while it
// is still what they read. Each line names what goes.
import assert from "node:assert/strict";

import type { FunctionSpec } from "iii-effect/contract";
import { NeedsPersonApproval } from "person-approval/contract";
import { asTheGateAsks } from "person-approval/testing";
import { test } from "vitest";

import type { Called } from "../src/called.ts";
import {
  deleteGroup,
  deleteOtherContacts,
  deletePerson,
  deletePhoto,
  describeDeleteGroup,
  describeDeleteOtherContacts,
  describeDeletePerson,
  describeDeletePhoto,
  describeEmptyTrash,
  describeMergePeople,
  describeUndoChanges,
  emptyTrash,
  mergePeople,
  NotOffered,
  NotTheirLabel,
  NotWhatWasApproved,
  replacePhoto,
  undoChanges,
} from "../src/contracts.ts";
import { allowed, denied, linesOf, runs } from "./approvals.ts";
import type { Route } from "./approvals.ts";

/** What each contact is called; the third has no name. */
const NAMES = new Map([
  ["c1", "Ada Lovelace"],
  ["c2", "Ada L."],
]);
/** A contact Google knows by all but a name. */
const BOSS = {
  emailAddresses: [{ value: "boss@example.com" }, { value: "b@example.com" }],
  names: [{ displayName: " " }],
  organizations: [{ title: "Boss" }, { name: "Engines Ltd" }],
  phoneNumbers: [{ value: "+44 7700 900123" }],
};
/** Two that Google knows by all but a name, the second by a company alone. */
const UNNAMED = new Map([
  ["c4", BOSS],
  ["c5", { ...BOSS, emailAddresses: [], phoneNumbers: [] }],
]);
const LABEL = {
  formattedName: "Friends",
  groupType: "USER_CONTACT_GROUP",
  memberCount: 2,
  memberResourceNames: ["people/c1", "people/c2"],
  name: "Friends",
};
const google: Route = ({ method, path }) => {
  const id = /^\/v1\/people\/(?<id>c\d)/u.exec(path)?.groups?.id ?? "c1";
  if (path.startsWith("/v1/contactGroups/")) {
    return method === "GET" ? { ...LABEL, resourceName: path.slice(4) } : {};
  }
  const name = NAMES.get(id);
  const person = {
    resourceName: `people/${id}`,
    ...(name !== undefined && { names: [{ displayName: name }] }),
    ...UNNAMED.get(id),
  };
  return path.endsWith("Photo") ? { person } : person;
};

/** One delete: as the person read it, with something else than they read, and without their yes. */
const heldTo = <
  I extends object,
  O,
  E extends Error & { readonly _tag: string },
>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  gone: string,
  others: readonly Partial<I>[]
) => {
  test(`${contract.id} runs once approved, and only for what the person read`, async () => {
    const done = await allowed(contract, input, google);
    assert.equal(done.failure, undefined, String(done.failure));
    assert.equal(done.changes.at(-1)?.path, gone);
    for (const other of others) {
      // oxlint-disable-next-line no-await-in-loop -- one call after the other.
      const { changes, failure } = await allowed(
        contract,
        { ...input, ...other },
        google
      );
      assert.ok(failure instanceof NotWhatWasApproved, JSON.stringify(other));
      assert.doesNotMatch(failure.message, /Ada|Friends/u);
      assert.deepEqual(changes, []);
    }
    for (const { failure, sent } of [
      await denied(contract, input, google),
      await runs(contract, input, google),
    ]) {
      assert.ok(failure instanceof NeedsPersonApproval, String(failure));
      assert.deepEqual(sent, []);
    }
  });
};

const ADA = { name: "Ada Lovelace", resource_name: "people/c1" };
const BOTH = {
  names: ["Ada Lovelace", null],
  resource_names: ["people/c1", "people/c3"],
};
const FRIENDS = {
  member_count: 2,
  name: "Friends",
  resource_name: "contactGroups/a1",
};
heldTo(deletePerson, ADA, "/v1/people/c1:deleteContact", [
  { name: "ada lovelace" },
  { name: null },
  { resource_name: "people/c2" },
]);
heldTo(deletePhoto, ADA, "/v1/people/c1:deleteContactPhoto", [
  { name: null },
  { resource_name: "people/c2" },
]);
heldTo(mergePeople, BOTH, "/v1/people:batchDeleteContacts", [
  { names: ["Ada Lovelace", "Ada L."] },
  { resource_names: ["people/c3", "people/c1"] },
]);
heldTo(deleteGroup, FRIENDS, "/v1/contactGroups/a1", [
  { name: "friends" },
  { member_count: 11 },
  { member_count: null },
]);
/** The label with its contacts, in another order than Google gives them. */
const WITH_CONTACTS = {
  ...FRIENDS,
  delete_contacts: true,
  members: ["people/c2", "people/c1"],
};
heldTo(deleteGroup, WITH_CONTACTS, "/v1/contactGroups/a1", [
  { name: "friends" },
  { members: ["people/c1", "people/c3"] },
  { member_count: 1, members: ["people/c1"] },
  { member_count: 3, members: ["people/c1", "people/c2", "people/c3"] },
]);

/** Google answering for people/c1 as another contact of the same name. */
const renamed: Route = (sent) => {
  const answer = google(sent);
  return sent.method === "GET" && sent.path === "/v1/people/c1"
    ? { names: [{ displayName: "Ada Lovelace" }], resourceName: "people/c9" }
    : answer;
};
const OTHER_WAY = {
  names: BOTH.names.toReversed(),
  resource_names: BOTH.resource_names.toReversed(),
};
test.each([
  ["a deletion", async () => await allowed(deletePerson, ADA, renamed)],
  ["a merge into it", async () => await allowed(mergePeople, BOTH, renamed)],
  [
    "a merge that deletes it",
    async () => await allowed(mergePeople, OTHER_WAY, renamed),
  ],
  ["a photo deleted", async () => await allowed(deletePhoto, ADA, renamed)],
  [
    "a photo replaced",
    async () =>
      await allowed(replacePhoto, { ...ADA, photo: "iVBORw0KGgo=" }, renamed),
  ],
] as const)(
  "a contact that Google answers under another resource name is not the one the person read: %s",
  async (_, asked) => {
    const { changes, failure } = await asked();
    assert.ok(failure instanceof NotWhatWasApproved, String(failure));
    assert.equal(failure.reason, "other_name");
    assert.deepEqual(changes, []);
  }
);

test.each([
  ["boss@example.com", "people/c4"],
  ["b@example.com", "people/c4"],
  ["+44 7700 900123", "people/c4"],
  ["Engines Ltd", "people/c5"],
])(
  "a contact without a name is held to what else tells who it is: %s",
  async (known, resource_name) => {
    const [line = ""] = await linesOf(describeDeletePerson, [
      { name: { known_by: known }, resource_name },
    ]);
    assert.ok(
      line.includes(`WITHOUT A NAME, "${known}" (${resource_name})`),
      line
    );
    const input = { name: { known_by: known }, resource_name };
    type Input = Omit<typeof input, "name"> & { readonly name: Called };
    for (const deletes of [
      async (given: Input) => await allowed(deletePerson, given, google),
      async (given: Input) => await allowed(deletePhoto, given, google),
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one call after the other.
      const done = await deletes(input);
      assert.equal(done.failure, undefined);
      assert.equal(done.changes.length, 1);
      for (const other of [
        // Google knows what tells who it is, so the person has to read it.
        { name: null },
        { name: { known_by: "ada@example.com" } },
        { name: { known_by: "Boss" } },
        { name: known },
        { resource_name: "people/c1" },
        { resource_name: "people/c3" },
        // Its company where it has an address, and an address where it has none.
        {
          resource_name:
            resource_name === "people/c4" ? "people/c5" : "people/c4",
        },
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- one call after the other.
        const { changes, failure } = await deletes({ ...input, ...other });
        assert.ok(failure instanceof NotWhatWasApproved, JSON.stringify(other));
        assert.deepEqual(changes, []);
      }
    }
  }
);

test("a label is deleted with its contacts only when each of them is named, and Google's own never", async () => {
  const { members: _, ...unnamed } = WITH_CONTACTS;
  for (const [input, why] of [
    [unnamed, /does not name each of the contacts/u],
    [{ ...WITH_CONTACTS, member_count: null }, /nobody can say how many/u],
    [{ ...WITH_CONTACTS, member_count: 3 }, /does not name each/u],
    [
      { ...WITH_CONTACTS, members: ["people/c1", "people/c1"] },
      /does not name each/u,
    ],
    [
      {
        ...WITH_CONTACTS,
        member_count: 1001,
        members: Array.from({ length: 1001 }, (__, at) => `people/c${at}`),
      },
      /more than 1000 contacts would go/u,
    ],
    [{ ...WITH_CONTACTS, delete_contacts: false }, /names members/u],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const [line = ""] = await linesOf(describeDeleteGroup, [input]);
    assert.match(line, /^This will be REFUSED and changes nothing/u);
    assert.match(line, why);
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const { failure, sent } = await runs(deleteGroup, input, google);
    assert.equal(failure?._tag, "CallFailed");
    assert.match(failure.message, why);
    assert.deepEqual(sent, []);
  }
  for (const groupType of ["SYSTEM_CONTACT_GROUP", undefined]) {
    for (const input of [FRIENDS, WITH_CONTACTS]) {
      // oxlint-disable-next-line no-await-in-loop -- one call after the other.
      const { changes, failure } = await allowed(deleteGroup, input, () => ({
        ...LABEL,
        groupType: groupType ?? null,
        resourceName: "contactGroups/a1",
      }));
      assert.deepEqual(changes, []);
      assert.ok(
        failure !== undefined &&
          (groupType === undefined || failure instanceof NotTheirLabel),
        String(failure)
      );
    }
  }
  // Google leaves the count out: nobody can say then that these are all.
  const { memberCount: __, ...uncounted } = LABEL;
  const { changes, failure } = await allowed(
    deleteGroup,
    WITH_CONTACTS,
    () => ({ ...uncounted, resourceName: "contactGroups/a1" })
  );
  assert.ok(failure instanceof NotWhatWasApproved);
  assert.deepEqual(changes, []);
});

test("the lines name what goes, and say what Google's pages say of getting it back, no more", async () => {
  const lines = [
    ...(await linesOf(describeDeletePerson, [ADA, { ...ADA, name: null }])),
    ...(await linesOf(describeMergePeople, [BOTH])),
    ...(await linesOf(describeDeletePhoto, [ADA])),
    ...(await linesOf(describeDeleteGroup, [
      FRIENDS,
      WITH_CONTACTS,
      { ...FRIENDS, delete_contacts: false, member_count: 1 },
    ])),
    ...(await linesOf(describeEmptyTrash, [
      {},
      { resource_names: ["people/c1"] },
    ])),
    ...(await linesOf(describeUndoChanges, [{ to: "2026-12-01T09:00:00Z" }])),
    ...(await linesOf(describeDeleteOtherContacts, [
      { resource_names: ["otherContacts/c1", "otherContacts/c2"] },
    ])),
  ];
  const BIN =
    "Google Contacts may keep it in its bin for 30 days, or it is gone FOR GOOD";
  assert.deepEqual(
    lines.map((line) => line.replace(/\. As default account$/u, "")),
    [
      `Delete the contact "Ada Lovelace" (people/c1). ${BIN}`,
      `Delete the contact WITHOUT NAME, EMAIL, PHONE OR COMPANY (people/c1). ${BIN}`,
      `Merge into "Ada Lovelace" (people/c1), DELETE WITHOUT NAME, EMAIL, PHONE OR COMPANY (people/c3). LOST: its photo, "File as"; name, birthday, gender if the first has one. MAYBE FOR GOOD`,
      'Delete the photo of the contact "Ada Lovelace" (people/c1). Nothing here brings it back. Google Contacts may, for 30 days, by undoing ALL changes to contacts since',
      'Delete the label "Friends" FOR GOOD. Its contacts stay (2 contacts), but nothing says any more that they were in it',
      'Delete the label "Friends" AND EVERY CONTACT in it: 2 contacts. Google Contacts may keep the contacts in its bin for 30 days, or they are gone FOR GOOD',
      'Delete the label "Friends" FOR GOOD. Its contacts stay (1 contact), but nothing says any more that they were in it',
      "Delete ALL contacts in the bin FOR GOOD",
      "Delete 1 contact in the bin FOR GOOD: people/c1",
      "Put ALL contacts back as they were at 2026-12-01T09:00:00Z: every change since is lost",
      "Delete 2 other contacts, NOT to the bin: otherContacts/c1, otherContacts/c2. Only undoing ALL changes to contacts since brings them back, for 30 days",
    ]
  );
});

const several = (count: number, name: string) => ({
  names: Array.from({ length: count }, (_, at) => `${name} ${at}`),
  resource_names: Array.from(
    { length: count },
    (_, at) => `people/c421089675310293847${at}`
  ),
});

test("everybody who goes stands in the line in every length, or the call is refused", async () => {
  for (const count of [2, 3, 4, 5]) {
    const input = several(count, "Lovelace");
    // oxlint-disable-next-line no-await-in-loop -- one count after the other.
    const lines = await linesOf(describeMergePeople, [input]);
    for (const line of lines) {
      assert.ok(line.length <= 256, line);
      const isAll = input.names.every((name) => line.includes(`"${name}"`));
      assert.ok(isAll || /REFUSED/iu.test(line), line);
      assert.match(line, /MAYBE FOR GOOD|gone FOR GOOD|^This will be REFUSED/u);
    }
  }
  // Of one name short, one twice and too many the person reads that it will be refused.
  for (const [input, why] of [
    [{ names: ["Ada"], resource_names: ["people/c1", "people/c2"] }, /match/u],
    [
      { names: ["Ada", "Ada"], resource_names: ["people/c1", "people/c1"] },
      /twice/u,
    ],
    [several(6, "A"), /names more than/u],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const [line = ""] = await linesOf(describeMergePeople, [input]);
    assert.match(line, /^This will be REFUSED and changes nothing/u);
    assert.match(line, why);
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const { failure, sent } = await runs(mergePeople, input, google);
    assert.equal(failure?._tag, "CallFailed");
    assert.match(failure.message, why);
    assert.deepEqual(sent, []);
  }
});

/** The longest name each of so many contacts may have, all alike. */
const longestIn = async (count: number) => {
  const lines = await linesOf(
    describeMergePeople,
    Array.from({ length: 120 }, (_, letters) => ({
      ...several(count, ""),
      names: Array.from({ length: count }, () => "a".repeat(letters + 1)),
    }))
  );
  return lines.findIndex((line) => /REFUSED/u.test(line));
};

test("so long may the names be with ids of Google's length, as the README says", async () => {
  assert.deepEqual(
    await Promise.all([2, 3].map(async (n) => await longestIn(n))),
    [31, 9]
  );
});

test("a sign nobody sees shows by its number, one that makes an emoji too", async () => {
  for (const [name, shown] of [
    ["Ada\u200D", String.raw`Ada\u200d`],
    ["Ada\u3164", String.raw`Ada\u3164`],
    ["Ada\u180E", String.raw`Ada\u180e`],
    ["Ada\u2062", String.raw`Ada\u2062`],
    ["Ada\u{E0041}", String.raw`Ada\u{e0041}`],
    ["Ada\u034F", String.raw`Ada\u034f`],
    ["Ada\u2800", String.raw`Ada\u2800`],
    ["Ada\u00A0L", String.raw`Ada\u00a0L`],
    ["Ada\u202E", String.raw`Ada\u202e`],
    ["Ada \u2764\uFE0F", `Ada \u2764${String.raw`\ufe0f`}`],
    [
      "Ada \u{1F469}\u200D\u{1F4BB}\u200D",
      `Ada \u{1F469}${String.raw`\u200d`}\u{1F4BB}${String.raw`\u200d`}`,
    ],
    ["J\u00FCrg O'Neil", "J\u00FCrg O'Neil"],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one name after the other.
    const [line = ""] = await linesOf(describeDeletePerson, [{ ...ADA, name }]);
    assert.ok(line.startsWith(`Delete the contact "${shown}" (`), line);
  }
});

test("what Google's API does not offer refuses without asking anybody", async () => {
  for (const { failure, sent } of [
    await runs(emptyTrash, {}, google),
    await runs(undoChanges, { to: "2026-12-01T09:00:00Z" }, google),
    await runs(
      deleteOtherContacts,
      { resource_names: ["otherContacts/c1"] },
      google
    ),
  ]) {
    assert.ok(failure instanceof NotOffered, String(failure));
    assert.deepEqual(sent, []);
  }
});

test("of what cannot act yet the describe function says that every call is refused, and why", async () => {
  const { result } = await runs(
    describeUndoChanges,
    { arguments: { to: "2026-12-01T09:00:00Z" } },
    () => ({})
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.refused, undoChanges.refuses);
  assert.match(result.success.refused ?? "", /\w/u);
  // Also where a field is too many: without it the call would be refused all the same.
  const more = await runs(
    asTheGateAsks(describeUndoChanges),
    { arguments: { a_stranger: "q", to: "2026-12-01T09:00:00Z" } },
    () => ({})
  );
  assert.ok(more.result._tag === "Success");
  assert.equal(more.result.success.refused, undoChanges.refuses);
});
