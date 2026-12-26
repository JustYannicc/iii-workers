// What runs and what is left to the function that asks: a photo that would be lost, and fields a
// write does not take.
import assert from "node:assert/strict";

import type { Sent } from "connect/testing";
import { NeedsPersonApproval } from "person-approval/contract";
import { test } from "vitest";

import {
  addDelegate,
  AsksFirst,
  describeAddDelegate,
  describeRemoveDelegate,
  describeReplacePhoto,
  FieldNotTaken,
  modifyMembers,
  NotOffered,
  NotWhatWasApproved,
  replacePhoto,
  UnexpectedAnswer,
  updateGroup,
  updatePerson,
  updatePhoto,
} from "../src/contracts.ts";
import { allowed, denied, lineOf, runs, untyped } from "./approvals.ts";

type Photo = Readonly<Record<string, string | boolean>>;

const SET = { url: "https://example.com/ada.png" };
const DEFAULT = { default: true, url: "https://example.com/default.png" };

const ADA = {
  names: [{ displayName: "Ada Lovelace" }],
  resourceName: "people/c7",
};
const ada = (photos?: readonly Photo[]) =>
  photos === undefined ? ADA : { ...ADA, photos: [...photos] };

const there =
  (photos?: readonly Photo[]) =>
  ({ method }: Sent) =>
    method === "GET" ? ada(photos) : { person: ada([SET]) };

const input = { photo: "iVBORw0KGgo=", resource_name: "people/c7" };

test("a photo is set where there is none, and left to the one that asks anywhere else", async () => {
  const none = await runs(updatePhoto, input, there([DEFAULT]));
  assert.equal(none.failure, undefined);
  assert.equal(none.changes.length, 1);
  // Only the contact's own photo counts, so its Google profile's is left out of the look.
  assert.equal(none.sent[0]?.query?.sources, "READ_SOURCE_TYPE_CONTACT");
  for (const photos of [
    [SET],
    [DEFAULT, SET],
    [{ ...SET, default: false }],
    [],
    undefined,
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const { changes, failure } = await runs(updatePhoto, input, there(photos));
    assert.ok(failure instanceof AsksFirst, JSON.stringify(photos));
    assert.equal(failure.function_id, "google-contacts::photos::replace");
    assert.deepEqual(changes, []);
  }
});

test("a photo is replaced once approved, and only of the contact the person read", async () => {
  const known = { ...input, name: "Ada Lovelace" };
  const done = await allowed(replacePhoto, known, there([SET]));
  assert.ok(done.result._tag === "Success", JSON.stringify(done.result));
  assert.equal(done.changes.length, 1);
  for (const name of ["Ada", "ada lovelace", null]) {
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const { changes, failure } = await allowed(
      replacePhoto,
      { ...known, name },
      there([SET])
    );
    assert.ok(failure instanceof NotWhatWasApproved, String(name));
    assert.doesNotMatch(failure.message, /Lovelace/u);
    assert.deepEqual(changes, []);
  }
  // A contact with an address alone is called what its profile is, as people::get says it.
  const profile = await allowed(replacePhoto, known, ({ method, query }) => {
    if (method !== "GET") {
      return { person: ada([SET]) };
    }
    return query?.sources === undefined ? ADA : { resourceName: "people/c7" };
  });
  assert.ok(profile.result._tag === "Success", JSON.stringify(profile.result));
  const no = await denied(replacePhoto, known, there([SET]));
  assert.ok(no.failure instanceof NeedsPersonApproval);
  assert.deepEqual(no.sent, []);
});

test("a field a write does not take is refused by its name, nested ones too", async () => {
  const id = { resource_name: "people/c7" };
  const asked = [
    [runs(untyped(updatePerson), { ...id, email: "a@b.c" }, there()), "email"],
    [
      runs(
        untyped(updatePerson),
        { ...id, phones: [{ label: "work", value: "+1 555 0100" }] },
        there()
      ),
      "label",
    ],
    [
      runs(
        untyped(modifyMembers),
        { add: ["people/c1"], delete: true, group: "contactGroups/a1" },
        there()
      ),
      "delete",
    ],
  ] as const;
  for (const [answer, field] of asked) {
    // oxlint-disable-next-line no-await-in-loop -- one answer after the other.
    const { failure, sent } = await answer;
    assert.ok(failure instanceof FieldNotTaken, field);
    assert.deepEqual(failure.fields, [field]);
    assert.deepEqual(sent, []);
  }
});

test("a delegate is refused before anybody is asked", async () => {
  const { failure, sent } = await runs(
    addDelegate,
    { email: "bo@example.com" },
    there()
  );
  assert.ok(failure instanceof NotOffered);
  assert.deepEqual(sent, []);
});

test.each([
  ["added", describeAddDelegate],
  ["taken away", describeRemoveDelegate],
])(
  "a delegate who is %s is said with what is odd about their address",
  async (_, describe) => {
    assert.match(
      await lineOf(describe, { email: "bo@ex\u0430mple.com" }),
      /"bo@ex\u0430mple\.com" \(CYRILLIC \u0430\)/u
    );
    // A letter such as \u00FC refuses nothing a plain one would not.
    const lineTo = async (before: number, host: string) =>
      await lineOf(describe, { email: `${"b".repeat(before)}@${host}` });
    const { length } = await lineTo(40, "example.com");
    const most = 40 + 256 - length;
    const plain = await lineTo(most, "example.com");
    assert.equal(plain.length, 256);
    assert.match(await lineTo(most + 1, "example.com"), /will be refused/u);
    const umlaut = await lineTo(most, "ex\u00E4mple.com");
    assert.equal(umlaut.length, 256);
  }
);

test("what cannot be read cannot be handed back, so it is not replaced", async () => {
  const id = { resource_name: "people/c7" };
  const odd = await runs(updatePerson, { ...id, notes: "Hi" }, () => ({
    ...ADA,
    biographies: ["Likes engines."],
  }));
  assert.ok(odd.failure instanceof UnexpectedAnswer, String(odd.failure));
  assert.deepEqual(odd.changes, []);
  const nameless = await runs(
    updateGroup,
    { name: "Friends", resource_name: "contactGroups/a1" },
    () => ({ etag: "g1", resourceName: "contactGroups/a1" })
  );
  assert.ok(nameless.failure instanceof UnexpectedAnswer);
  assert.deepEqual(nameless.changes, []);
});

test("the lines say what Google's pages say follows, and no more", async () => {
  const photo = {
    name: "Ada Lovelace",
    photo: "iVBORw0KGgo=",
    resource_name: "people/c7",
  };
  assert.equal(
    await lineOf(describeReplacePhoto, photo),
    'Replace the photo of the contact "Ada Lovelace" (people/c7) with a PNG image, 8 bytes. Nothing here brings the OLD PHOTO back. Google Contacts may, for 30 days, by undoing ALL changes to contacts since. As default account'
  );
  assert.match(
    await lineOf(describeReplacePhoto, { ...photo, name: "Ada ".repeat(20) }),
    /Nothing here brings the OLD PHOTO back\. As/u
  );
  assert.match(
    await lineOf(describeAddDelegate, { email: "bo@example.com" }),
    /see, change and delete ALL contacts of the account, its Other contacts too/u
  );
});
