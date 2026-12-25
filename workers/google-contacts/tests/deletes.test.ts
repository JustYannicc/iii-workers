// What this worker cannot give back goes only once the person approved exactly that, and only while it
// is still what they read. Each line names what goes.
import assert from "node:assert/strict";

import type { FunctionSpec } from "iii-effect/contract";
import { NeedsPersonApproval } from "person-approval/contract";
import { test } from "vitest";

import {
  deleteGroup,
  deleteOtherContacts,
  deletePeople,
  deletePerson,
  deletePhoto,
  describeDeleteGroup,
  describeDeleteOtherContacts,
  describeDeletePeople,
  describeDeletePerson,
  describeDeletePhoto,
  describeEmptyTrash,
  describeMergePeople,
  describeUndoChanges,
  emptyTrash,
  mergePeople,
  NotOffered,
  NotWhatWasApproved,
  undoChanges,
} from "../src/contracts.ts";
import { allowed, denied, linesOf, runs } from "./approvals.ts";
import type { Route } from "./approvals.ts";

/** What each contact is called; the third has no name. */
const NAMES = new Map([
  ["c1", "Ada Lovelace"],
  ["c2", "Ada L."],
]);
const google: Route = ({ method, path }) => {
  const id = /^\/v1\/people\/(?<id>c\d)/u.exec(path)?.groups?.id ?? "c1";
  if (path.startsWith("/v1/contactGroups/")) {
    return method === "GET"
      ? {
          formattedName: "Friends",
          memberCount: 12,
          name: "Friends",
          resourceName: "contactGroups/a1",
        }
      : {};
  }
  const name = NAMES.get(id);
  const person = {
    resourceName: `people/${id}`,
    ...(name !== undefined && { names: [{ displayName: name }] }),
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
  member_count: 12,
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
heldTo(deletePeople, BOTH, "/v1/people:batchDeleteContacts", [
  { names: [null, "Ada Lovelace"] },
  { names: ["Ada Lovelace", "Ada L."] },
  { resource_names: ["people/c1", "people/c2"] },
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

test("the lines name what goes, and say what Google's pages say of getting it back, no more", async () => {
  const lines = [
    ...(await linesOf(describeDeletePerson, [ADA, { ...ADA, name: null }])),
    ...(await linesOf(describeDeletePeople, [BOTH])),
    ...(await linesOf(describeMergePeople, [BOTH])),
    ...(await linesOf(describeDeletePhoto, [ADA])),
    ...(await linesOf(describeDeleteGroup, [
      FRIENDS,
      { ...FRIENDS, delete_contacts: true },
      { ...FRIENDS, delete_contacts: true, member_count: null },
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
      `Delete the contact WITHOUT A NAME (people/c1). ${BIN}`,
      `Delete 2 contacts: "Ada Lovelace" (people/c1), WITHOUT A NAME (people/c3). ${BIN.replace("keep it", "keep them").replace("it is", "they are")}`,
      `Merge into the contact "Ada Lovelace" (people/c1) and DELETE WITHOUT A NAME (people/c3). LOST: photos, and names and birthdays the first has too. ${BIN}`,
      'Delete the photo of the contact "Ada Lovelace" (people/c1). Nothing here brings it back. Google Contacts may, for 30 days, by undoing ALL changes to contacts since',
      'Delete the label "Friends" FOR GOOD. Its contacts stay (12 contacts), but nothing says any more that they were in it',
      'Delete the label "Friends" AND EVERY CONTACT in it: 12 contacts. Google Contacts may keep the contacts in its bin for 30 days, or they are gone FOR GOOD',
      'Delete the label "Friends" AND EVERY CONTACT in it: contacts, Google does not say how many. Google Contacts may keep the contacts in its bin for 30 days, or they are gone FOR GOOD',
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
    (_, at) => `people/c10000000${at}`
  ),
});

test("everybody who goes stands in the line in every length, or the call is refused", async () => {
  for (const count of [2, 3, 4, 5, 6, 8]) {
    const input = several(count, "Lovelace");
    // oxlint-disable-next-line no-await-in-loop -- one count after the other.
    const lines = await Promise.all([
      linesOf(describeDeletePeople, [input]),
      linesOf(describeMergePeople, [input]),
    ]);
    for (const line of lines.flat()) {
      assert.ok(line.length <= 256, line);
      const isAll = input.names.every((name) => line.includes(`"${name}"`));
      assert.ok(isAll || /REFUSED/iu.test(line), line);
      assert.match(line, /MAYBE FOR GOOD|gone FOR GOOD/u);
    }
  }
  const [four] = await linesOf(describeDeletePeople, [several(4, "Lovelace")]);
  assert.doesNotMatch(four ?? "", /refused/iu);
  const many = await runs(deletePeople, several(9, "Lovelace"), google);
  assert.equal(many.failure?._tag, "CallFailed");
  assert.deepEqual(many.sent, []);
  // One name short, or one twice.
  for (const input of [
    { names: ["Ada"], resource_names: ["people/c1", "people/c2"] },
    { names: ["Ada", "Ada"], resource_names: ["people/c1", "people/c1"] },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const { failure, sent } = await runs(deletePeople, input, google);
    assert.equal(failure?._tag, "CallFailed");
    assert.deepEqual(sent, []);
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
