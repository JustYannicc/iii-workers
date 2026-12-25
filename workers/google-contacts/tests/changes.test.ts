// Changing saved contacts, against a stand-in for connect answering in Google's documented shapes.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  Changed,
  createPeople,
  createPerson,
  deletePeople,
  deletePerson,
  deletePhoto,
  updatePeople,
  updatePerson,
  updatePhoto,
} from "../src/contracts.ts";
import { DETAIL_FIELDS } from "../src/person.ts";
import { asking, once } from "./gate.ts";
import { functions } from "./support.ts";

/** A saved contact as people.get answers it, with its CONTACT source and etag. */
const saved = (
  id: string,
  etag: string,
  more: Record<string, unknown> = {}
) => ({
  emailAddresses: [{ type: "home", value: `${id}@example.com` }],
  etag: `%person-${etag}`,
  metadata: {
    objectType: "PERSON",
    sources: [{ etag, id: `0x${id}`, type: "CONTACT" }],
  },
  names: [{ displayName: `Person ${id}`, givenName: "Person" }],
  resourceName: `people/c${id}`,
  ...more,
});

/** Google for one contact: a read answers it, a change answers it changed as asked. */
const google =
  (contacts: Record<string, ReturnType<typeof saved>>) =>
  (sent: Sent): Answer => {
    const id = /^\/v1\/people\/c(?<id>\w+)(?<verb>:\w+)?$/u.exec(
      sent.path
    )?.groups;
    const person = id === undefined ? undefined : contacts[id.id ?? ""];
    if (sent.method === "GET" && person !== undefined) {
      return { body: person, status: 200 };
    }
    if (sent.method === "PATCH" && id?.verb === ":updateContact") {
      return {
        body: {
          ...(typeof sent.body === "object" && sent.body !== null
            ? sent.body
            : {}),
          etag: "%new",
        },
        status: 200,
      };
    }
    return { body: {}, status: 200 };
  };

test("creating a contact sends Google's Person and reads it back in full", async () => {
  const { run, sent } = withConnect(functions(), {
    body: saved("9", "e9"),
    status: 200,
  });
  const result = await run(
    call(createPerson, {
      account: "work",
      birthday: { day: 10, month: 12 },
      emails: [{ type: "work", value: "ada@example.com" }],
      name: { family: "Lovelace", given: "Ada" },
      notes: "Met at the demo.",
    })
  );
  assert.deepEqual(sent, [
    {
      account: "work",
      body: {
        biographies: [{ contentType: "TEXT_PLAIN", value: "Met at the demo." }],
        birthdays: [{ date: { day: 10, month: 12 } }],
        emailAddresses: [{ type: "work", value: "ada@example.com" }],
        names: [{ familyName: "Lovelace", givenName: "Ada" }],
      },
      method: "POST",
      path: "/v1/people:createContact",
      query: { personFields: DETAIL_FIELDS },
      service: "google-contacts",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.equal(result.success.resource_name, "people/c9");
  assert.equal(result.success.etag, "e9");
});

test("creating many sends them in one batch and answers the people Google created", async () => {
  const { run, sent } = withConnect(functions(), {
    body: {
      createdPeople: [
        {
          httpStatusCode: 200,
          person: saved("1", "a"),
          requestedResourceName: "",
        },
        {
          httpStatusCode: 200,
          person: saved("2", "b"),
          requestedResourceName: "",
        },
      ],
    },
    status: 200,
  });
  const result = await run(
    call(createPeople, {
      contacts: [
        { name: { given: "One" } },
        { phones: [{ value: "+1 555 0100" }] },
      ],
    })
  );
  assert.deepEqual(sent[0]?.body, {
    contacts: [
      { contactPerson: { names: [{ givenName: "One" }] } },
      { contactPerson: { phoneNumbers: [{ value: "+1 555 0100" }] } },
    ],
    readMask: DETAIL_FIELDS,
  });
  assert.equal(sent[0]?.path, "/v1/people:batchCreateContacts");
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.people.map((each) => each.resource_name),
    ["people/c1", "people/c2"]
  );
});

test("an update reads the contact, then sends it back with the change and only the changed fields named", async () => {
  const { run, sent } = withConnect(
    functions(),
    google({ 7: saved("7", "e7") })
  );
  const result = await run(
    call(updatePerson, {
      emails: [{ type: null, value: "new@example.com" }],
      etag: "e7",
      resource_name: "people/c7",
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    sent.map((each) => `${each.method} ${each.path}`),
    ["GET /v1/people/c7", "PATCH /v1/people/c7:updateContact"]
  );
  assert.deepEqual(sent[1]?.query, {
    personFields: DETAIL_FIELDS,
    updatePersonFields: "emailAddresses",
  });
  assert.deepEqual(sent[1]?.body, {
    ...saved("7", "e7"),
    emailAddresses: [{ value: "new@example.com" }],
  });
  assert.deepEqual(result.success.emails, [
    { type: null, value: "new@example.com" },
  ]);
  assert.deepEqual(result.success.before, {
    emails: [{ main: false, type: "home", value: "7@example.com" }],
  });
});

test("an update with an etag that is no longer the contact's writes nothing and fails with Changed", async () => {
  const { run, sent } = withConnect(
    functions(),
    google({ 7: saved("7", "e7-new") })
  );
  const result = await run(
    call(updatePerson, {
      etag: "e7-old",
      name: { given: "Late" },
      resource_name: "people/c7",
    })
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof Changed);
  assert.deepEqual(
    sent.map((each) => each.method),
    ["GET"]
  );
});

test("an update that changes nothing answers the contact as it is", async () => {
  const { run, sent } = withConnect(
    functions(),
    google({ 7: saved("7", "e7") })
  );
  const result = await run(call(updatePerson, { resource_name: "people/c7" }));
  assert.ok(result._tag === "Success");
  assert.equal(sent.length, 1);
});

test("updating many sends one mask for all, each contact keeping what it does not change", async () => {
  const { run, sent } = withConnect(functions(), (asked) =>
    asked.path === "/v1/people:batchUpdateContacts"
      ? {
          body: {
            updateResult: {
              "people/c1": { httpStatusCode: 200, person: saved("1", "x") },
              "people/c2": { httpStatusCode: 200, person: saved("2", "y") },
            },
          },
          status: 200,
        }
      : google({ 1: saved("1", "a"), 2: saved("2", "b") })(asked)
  );
  const result = await run(
    call(updatePeople, {
      contacts: [
        { name: { given: "Uno" }, resource_name: "people/c1" },
        { notes: null, resource_name: "people/c2" },
      ],
    })
  );
  assert.ok(result._tag === "Success");
  const batch = sent.find(
    (each) => each.path === "/v1/people:batchUpdateContacts"
  );
  assert.deepEqual(batch?.body, {
    contacts: {
      "people/c1": { ...saved("1", "a"), names: [{ givenName: "Uno" }] },
      "people/c2": { ...saved("2", "b"), biographies: [] },
    },
    readMask: DETAIL_FIELDS,
    updateMask: "biographies,names",
  });
  assert.equal(result.success.people.length, 2);
  assert.deepEqual(result.success.before, [
    {
      name: {
        family: null,
        given: "Person",
        middle: null,
        phonetic_family: null,
        phonetic_full: null,
        phonetic_given: null,
        phonetic_middle: null,
        phonetic_prefix: null,
        phonetic_suffix: null,
        prefix: null,
        suffix: null,
        unstructured: null,
      },
      resource_name: "people/c1",
    },
    { notes: null, resource_name: "people/c2" },
  ]);
});

test("deleting one or many contacts", async () => {
  const { run, sent } = asking(({ path }) => ({
    body: path.startsWith("/v1/people:batchGet")
      ? {
          responses: ["people/c1", "people/c2"].map((resourceName) => ({
            person: { resourceName },
            requestedResourceName: resourceName,
          })),
        }
      : { resourceName: "people/c7" },
    status: 200,
  }));
  const one = await run(
    once(deletePerson, { name: null, resource_name: "people/c7" })
  );
  const many = await run(
    once(deletePeople, {
      contacts: ["people/c1", "people/c2"].map((resource_name) => ({
        known_by: null,
        name: null,
        resource_name,
      })),
    })
  );
  assert.ok(one._tag === "Success" && many._tag === "Success");
  assert.deepEqual(
    sent
      .filter(({ method }) => method !== "GET")
      .map((each) => ({
        body: each.body,
        method: each.method,
        path: each.path,
      })),
    [
      {
        body: undefined,
        method: "DELETE",
        path: "/v1/people/c7:deleteContact",
      },
      {
        body: { resourceNames: ["people/c1", "people/c2"] },
        method: "POST",
        path: "/v1/people:batchDeleteContacts",
      },
    ]
  );
  assert.deepEqual(many.success.deleted, ["people/c1", "people/c2"]);
});

test("setting and removing a photo", async () => {
  const withPhoto = saved("7", "e7", {
    photos: [{ url: "https://example.com/photo.png" }],
  });
  const { run, sent } = asking((asked) => ({
    body:
      asked.method === "GET"
        ? saved("7", "e7", {
            photos: [{ default: true, url: "https://example.com/default.png" }],
          })
        : { person: asked.method === "PATCH" ? withPhoto : saved("7", "e7") },
    status: 200,
  }));
  const set = await run(
    call(updatePhoto, { photo: "iVBORw0KGgo=", resource_name: "people/c7" })
  );
  const removed = await run(
    once(deletePhoto, { name: "Person 7", resource_name: "people/c7" })
  );
  assert.ok(set._tag === "Success" && removed._tag === "Success");
  assert.deepEqual(sent[1]?.body, {
    personFields: DETAIL_FIELDS,
    photoBytes: "iVBORw0KGgo=",
  });
  assert.equal(sent[1]?.path, "/v1/people/c7:updateContactPhoto");
  assert.equal(set.success.photo_url, "https://example.com/photo.png");
  assert.equal(sent.at(-1)?.path, "/v1/people/c7:deleteContactPhoto");
  assert.equal(removed.success.photo_url, null);
});

test("names that are not saved contacts, and photos that are not base64, are refused before anything is sent", async () => {
  const { run, sent } = withConnect(functions(), { body: {}, status: 200 });
  const results = await Promise.all([
    run(
      call(deletePerson, {
        name: null,
        resource_name: "people/c1:deleteContact",
      })
    ),
    run(call(deletePerson, { name: null, resource_name: "people/123" })),
    run(call(updatePerson, { resource_name: "people/c1/../me" })),
    run(
      call(updatePhoto, { photo: "not base64!", resource_name: "people/c1" })
    ),
  ]);
  assert.deepEqual(
    results.map((each) => each._tag),
    ["Failure", "Failure", "Failure", "Failure"]
  );
  assert.deepEqual(sent, []);
});
