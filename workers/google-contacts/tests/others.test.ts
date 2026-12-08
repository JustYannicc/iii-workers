// Other contacts and the Workspace directory against a stand-in for connect, and reading many
// people at once.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";
import { withConnect } from "signalbox-connect/testing";

import {
  copyOtherContact,
  getPeople,
  listDirectory,
  listOtherContacts,
  searchDirectory,
} from "../src/contracts.ts";
import { DETAIL_FIELDS } from "../src/person.ts";
import { account, functions } from "./support.ts";

const grace = {
  emailAddresses: [{ value: "grace@example.com" }],
  names: [{ displayName: "Grace Hopper" }],
  photos: [{ url: "https://example.com/grace.png" }],
  resourceName: "otherContacts/c5",
};

await test("listing other contacts asks only for the fields Google allows them", async () => {
  const { run, sent } = withConnect(functions(), {
    body: { nextPageToken: "n2", otherContacts: [grace], totalSize: 7 },
    status: 200,
  });
  const result = await run(call(listOtherContacts, { limit: 1 }));
  assert.deepEqual(sent[0], {
    method: "GET",
    path: "/v1/otherContacts",
    query: {
      pageSize: "1",
      readMask: "names,emailAddresses,phoneNumbers,photos",
    },
    service: "google-contacts",
  });
  assert.ok(result._tag === "Success");
  assert.equal(
    result.success.people[0]?.photo_url,
    "https://example.com/grace.png"
  );
  assert.equal(result.success.next_page_token, "n2");
  assert.equal(result.success.total, 7);
});

await test("copying an other contact saves its name, emails and phones and answers the new contact", async () => {
  const { run, sent } = withConnect(functions(), {
    body: {
      ...grace,
      metadata: { sources: [{ etag: "e1", id: "1", type: "CONTACT" }] },
      resourceName: "people/c77",
    },
    status: 200,
  });
  const result = await run(
    call(copyOtherContact, { resource_name: "otherContacts/c5" })
  );
  assert.equal(
    sent[0]?.path,
    "/v1/otherContacts/c5:copyOtherContactToMyContactsGroup"
  );
  assert.deepEqual(sent[0]?.body, {
    copyMask: "emailAddresses,names,phoneNumbers",
    readMask: DETAIL_FIELDS,
  });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.resource_name, "people/c77");
  assert.equal(result.success.etag, "e1");
});

await test("the directory is searched and listed by one source at a time", async () => {
  const { run, sent } = withConnect(functions(), {
    body: {
      people: [
        { names: [{ displayName: "Ada" }], resourceName: "people/1001" },
      ],
      totalSize: 1,
    },
    status: 200,
  });
  const found = await run(call(searchDirectory, { query: "ada" }));
  const listed = await run(
    call(listDirectory, { limit: 50, source: "shared_contacts" })
  );
  assert.ok(found._tag === "Success" && listed._tag === "Success");
  assert.deepEqual(sent[0]?.query, {
    pageSize: "20",
    query: "ada",
    readMask: "names,emailAddresses,phoneNumbers,organizations,photos",
    sources: "DIRECTORY_SOURCE_TYPE_DOMAIN_PROFILE",
  });
  assert.equal(sent[0]?.path, "/v1/people:searchDirectoryPeople");
  assert.deepEqual(sent[1]?.query, {
    pageSize: "50",
    readMask: "names,emailAddresses,phoneNumbers,organizations,photos",
    sources: "DIRECTORY_SOURCE_TYPE_DOMAIN_CONTACT",
  });
  assert.equal(sent[1]?.path, "/v1/people:listDirectoryPeople");
  // The directory is its own service, turned on only for Workspace accounts.
  assert.deepEqual(
    sent.map((each) => each.service),
    ["google-contacts-directory", "google-contacts-directory"]
  );
  assert.equal(found.success.people[0]?.resource_name, "people/1001");
});

await test("reading many people reads each, and lists the ones Google refused as missing", async () => {
  const { run, sent } = withConnect(functions(), (asked) =>
    asked.path === "/v1/people/c404"
      ? {
          body: {
            error: { code: 404, message: "Requested entity was not found." },
          },
          status: 404,
        }
      : {
          body: {
            names: [{ displayName: "Found" }],
            resourceName: asked.path.slice(4),
          },
          status: 200,
        }
  );
  const result = await run(
    call(getPeople, {
      resource_names: ["people/c1", "people/1001", "people/c404"],
    })
  );
  assert.deepEqual(sent.map((each) => each.path).toSorted(), [
    "/v1/people/1001",
    "/v1/people/c1",
    "/v1/people/c404",
  ]);
  // A directory person is read through the directory service, a saved contact through Contacts.
  assert.deepEqual(
    sent.map((each) => `${each.path} ${each.service}`).toSorted(),
    [
      "/v1/people/1001 google-contacts-directory",
      "/v1/people/c1 google-contacts",
      "/v1/people/c404 google-contacts",
    ]
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.people.map((each) => each.resource_name),
    ["people/c1", "people/1001"]
  );
  assert.deepEqual(result.success.missing, [
    {
      reason:
        "Google Contacts answered HTTP 404: Requested entity was not found.",
      resource_name: "people/c404",
    },
  ]);
});

await test("a directory call naming no account goes to an account with the directory on, not the default", async () => {
  const { run, sent } = withConnect(
    functions([
      account("personal", ["google-contacts"]),
      account("work", ["google-contacts", "google-contacts-directory"]),
    ]),
    {
      body: { names: [{ displayName: "Ada" }], resourceName: "people/1001" },
      status: 200,
    }
  );
  await run(call(searchDirectory, { query: "ada" }));
  await run(call(getPeople, { resource_names: ["people/1001", "people/c1"] }));
  assert.deepEqual(
    sent
      .map((each) => `${each.path} ${String(each.account)} ${each.service}`)
      .toSorted(),
    [
      "/v1/people/1001 work google-contacts-directory",
      "/v1/people/c1 undefined google-contacts",
      "/v1/people:searchDirectoryPeople work google-contacts-directory",
    ]
  );
});
