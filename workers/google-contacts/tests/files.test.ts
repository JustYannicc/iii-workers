// Export and import around the formats: what is read and created through the API.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Predicate } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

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

test("exporting reads every contact in full and answers the file, only a label's contacts when asked", async () => {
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

// Google's address book in two pages: Ada, then Alan.
const paged = (sent: Sent): Answer =>
  sent.path === "/v1/people/me/connections"
    ? {
        body:
          sent.query?.pageToken === "p2"
            ? { connections: [alan] }
            : { connections: [ada], nextPageToken: "p2" },
        status: 200,
      }
    : google(sent);

test("an export comes in parts: 1000 contacts unless asked, and the next part from Google's page token", async () => {
  const { run, sent } = withConnect(functions(), paged);
  const first = await run(
    call(exportPeople, { format: "vcard", most_contacts: 1 })
  );
  assert.ok(first._tag === "Success");
  assert.equal(first.success.complete, false);
  assert.equal(first.success.next_page_token, "p2");
  assert.match(first.success.text, /Ada/u);
  assert.doesNotMatch(first.success.text, /Alan/u);
  const second = await run(
    call(exportPeople, { format: "vcard", most_contacts: 1, page_token: "p2" })
  );
  assert.ok(second._tag === "Success");
  assert.equal(second.success.complete, true);
  assert.equal(second.success.next_page_token, null);
  assert.match(second.success.text, /BEGIN:VCARD[\s\S]+Alan/u);
  const listed = sent.filter(
    (each) => each.path === "/v1/people/me/connections"
  );
  assert.deepEqual(
    listed.map((each) => each.query?.pageToken),
    [undefined, "p2"]
  );
  const before = sent.length;
  const unasked = await run(call(exportPeople, { format: "vcard" }));
  assert.ok(unasked._tag === "Success");
  assert.equal(
    sent.slice(before).find((each) => each.path === "/v1/people/me/connections")
      ?.query?.pageSize,
    "1000"
  );
});

test("importing creates each contact under a new label, in batches of 200", async () => {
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
  assert.deepEqual(
    sent.find(
      (each) => each.method === "POST" && each.path === "/v1/contactGroups"
    )?.body,
    { contactGroup: { name: "From my phone" } }
  );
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
  assert.equal(result.success.stopped, null);
});

test("a file with no contact in it creates nothing, not even a label", async () => {
  const { run, sent } = withConnect(functions(), google);
  const result = await run(
    call(importPeople, { format: "csv", text: "First Name,Last Name\r\n" })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.created, []);
  assert.equal(result.success.label, null);
  assert.equal(sent.length, 0);
});

test("an import Google refuses part way answers what was created and where it stopped, and goes on from there", async () => {
  let refuseSecond = true;
  const { run, sent } = withConnect(functions(), (asked) => {
    if (asked.path === "/v1/people:batchCreateContacts") {
      const batch = list(field(asked.body, "contacts")).length;
      const creates = sent.filter((each) => each.path === asked.path).length;
      if (refuseSecond && creates === 2) {
        return {
          body: { error: { code: 429, message: "Quota exceeded." } },
          status: 429,
        };
      }
      return {
        body: {
          createdPeople: Array.from({ length: batch }, (_, index) => ({
            person: { resourceName: `people/c${creates * 1000 + index}` },
          })),
        },
        status: 200,
      };
    }
    return google(asked);
  });
  const cards = Array.from(
    { length: 250 },
    (_, index) =>
      `BEGIN:VCARD\r\nVERSION:3.0\r\nFN:P ${index}\r\nN:${index};P;;;\r\nEND:VCARD\r\n`
  ).join("");
  const first = await run(
    call(importPeople, { format: "vcard", label_name: "Friends", text: cards })
  );
  assert.ok(first._tag === "Success");
  assert.equal(first.success.created.length, 200);
  assert.equal(first.success.stopped?.at, 200);
  // Where it stopped says why in connect's words, never Google's.
  assert.match(first.success.stopped?.reason ?? "", /HTTP 429/u);
  assert.ok(!(first.success.stopped?.reason ?? "").includes("Quota"));
  // The label of that name already existed, so none was created.
  assert.equal(first.success.label, "contactGroups/f1");
  assert.ok(
    !sent.some(
      (each) => each.method === "POST" && each.path === "/v1/contactGroups"
    )
  );
  refuseSecond = false;
  const rest = await run(
    call(importPeople, {
      format: "vcard",
      label_name: "Friends",
      start_at: 200,
      text: cards,
    })
  );
  assert.ok(rest._tag === "Success");
  assert.equal(rest.success.created.length, 50);
  assert.equal(rest.success.stopped, null);
});

test("a batch Google made and answered oddly is not made again: the import stops behind it, with what came before", async () => {
  const { run, sent } = withConnect(functions(), (asked) => {
    if (asked.path !== "/v1/people:batchCreateContacts") {
      return google(asked);
    }
    const creates = sent.filter((each) => each.path === asked.path).length;
    return creates === 2
      ? {
          body: { createdPeople: [{ person: { resourceName: "?? odd" } }] },
          status: 200,
        }
      : google(asked);
  });
  const cards = Array.from(
    { length: 450 },
    (_, index) =>
      `BEGIN:VCARD\r\nVERSION:3.0\r\nFN:P ${index}\r\nN:${index};P;;;\r\nEND:VCARD\r\n`
  ).join("");
  const result = await run(
    call(importPeople, { format: "vcard", label_name: "Friends", text: cards })
  );
  assert.ok(result._tag === "Success", String(result));
  assert.equal(result.success.created.length, 200);
  assert.equal(result.success.stopped?.at, 400);
  assert.match(
    result.success.stopped?.reason ?? "",
    /took the contacts from 200 to 399, .*look for them under the label/u
  );
});
