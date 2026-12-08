// Export and import around the formats: what is read and created through the API.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Predicate } from "effect";
import { call } from "iii-effect";
import { withConnect } from "signalbox-connect/testing";
import type { Answer, Sent } from "signalbox-connect/testing";

import { exportPeople, importPeople } from "../src/contracts.ts";
import { DETAIL_FIELDS } from "../src/person.ts";
import { functions } from "./support.ts";

const ada = {
  emailAddresses: [{ value: "ada@example.com" }],
  memberships: [
    {
      contactGroupMembership: { contactGroupResourceName: "contactGroups/f1" },
    },
  ],
  names: [
    { displayName: "Ada Lovelace", familyName: "Lovelace", givenName: "Ada" },
  ],
  resourceName: "people/c1",
};
const alan = {
  names: [
    { displayName: "Alan Turing", familyName: "Turing", givenName: "Alan" },
  ],
  resourceName: "people/c2",
};

/** A field of an unknown JSON value, or undefined. */
const field = (value: unknown, key: string): unknown =>
  Predicate.hasProperty(value, key) ? value[key] : undefined;
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

const google = (sent: Sent): Answer => {
  if (sent.path === "/v1/contactGroups") {
    return sent.method === "GET"
      ? {
          body: {
            contactGroups: [
              {
                formattedName: "Friends",
                name: "Friends",
                resourceName: "contactGroups/f1",
              },
            ],
          },
          status: 200,
        }
      : {
          body: { name: "Imported", resourceName: "contactGroups/new1" },
          status: 200,
        };
  }
  if (sent.path === "/v1/people:batchCreateContacts") {
    const count = list(field(sent.body, "contacts")).length;
    return {
      body: {
        createdPeople: Array.from({ length: count }, (_, index) => ({
          person: { resourceName: `people/c${100 + index}` },
        })),
      },
      status: 200,
    };
  }
  return { body: { connections: [ada, alan] }, status: 200 };
};

await test("exporting reads every contact in full and answers the file, only a label's contacts when asked", async () => {
  const { run, sent } = withConnect(functions(), google);
  const all = await run(call(exportPeople, { format: "vcard" }));
  const friends = await run(
    call(exportPeople, { format: "google_csv", label: "contactGroups/f1" })
  );
  assert.deepEqual(sent[0]?.query, {
    pageSize: "1000",
    personFields: DETAIL_FIELDS,
  });
  assert.ok(all._tag === "Success" && friends._tag === "Success");
  assert.equal(all.success.count, 2);
  assert.equal(all.success.file_name, "contacts.vcf");
  assert.equal(all.success.content_type, "text/vcard");
  assert.match(
    all.success.text,
    /BEGIN:VCARD[\s\S]+Ada Lovelace[\s\S]+Alan Turing/u
  );
  assert.equal(friends.success.count, 1);
  assert.match(friends.success.text, /Ada/u);
  assert.doesNotMatch(friends.success.text, /Alan/u);
  assert.match(friends.success.text, /Friends/u);
});

await test("importing creates each contact under a new label, in batches of 200", async () => {
  const { run, sent } = withConnect(functions(), google);
  const cards = Array.from(
    { length: 201 },
    (_, index) =>
      `BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Person ${index}\r\nN:${index};Person;;;\r\nEND:VCARD\r\n`
  ).join("");
  const result = await run(
    call(importPeople, {
      format: "vcard",
      label_name: "From my phone",
      text: cards,
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(sent[0]?.body, { contactGroup: { name: "From my phone" } });
  const batches = sent.filter(
    (each) => each.path === "/v1/people:batchCreateContacts"
  );
  assert.equal(batches.length, 2);
  const [first] = list(field(batches[0]?.body, "contacts"));
  assert.deepEqual(field(field(first, "contactPerson"), "memberships"), [
    {
      contactGroupMembership: {
        contactGroupResourceName: "contactGroups/myContacts",
      },
    },
    {
      contactGroupMembership: {
        contactGroupResourceName: "contactGroups/new1",
      },
    },
  ]);
  assert.equal(result.success.created.length, 201);
  assert.equal(result.success.label, "contactGroups/new1");
});

await test("a file with no contact in it creates nothing, not even a label", async () => {
  const { run, sent } = withConnect(functions(), google);
  const result = await run(
    call(importPeople, { format: "csv", text: "First Name,Last Name\r\n" })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.created, []);
  assert.equal(result.success.label, null);
  assert.equal(sent.length, 0);
});
