// Every field of Google Contacts' edit form, written and read back, and the edges review found in
// changes and batch reads.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Schema } from "effect";
import { call } from "iii-effect";
import { withConnect } from "signalbox-connect/testing";
import type { Answer, Sent } from "signalbox-connect/testing";

import { bodyOf } from "../src/body.ts";
import {
  Changed,
  getGroups,
  getPeople,
  modifyMembers,
  ServiceRefused,
  updatePeople,
  updatePerson,
} from "../src/contracts.ts";
import { DETAIL_FIELDS, detailsOf, GooglePerson } from "../src/person.ts";
import { functions } from "./support.ts";

await test("every field of the edit form becomes the Person field Google writes", () => {
  const { body, mask } = bodyOf({
    chat: [{ protocol: "jabber", username: "ada.chat@example.com" }],
    custom_fields: [{ key: "Team", value: "Engines" }],
    events: [{ date: { day: 8, month: 7, year: 1835 }, type: "anniversary" }],
    file_as: "Lovelace, Ada",
    internet_calls: [{ type: "work", value: "sip:ada@example.com" }],
    labels: ["contactGroups/myContacts", "contactGroups/f1"],
    name: {
      family: "Lovelace",
      given: "Ada",
      phonetic_given: "AY-da",
      prefix: "Countess",
      suffix: "of Lovelace",
    },
    nicknames: ["Enchantress of Numbers"],
    relations: [{ person: "William King", type: "spouse" }],
    websites: [{ value: "https://example.com/ada" }],
  });
  assert.deepEqual(mask, [
    "events",
    "fileAses",
    "imClients",
    "memberships",
    "names",
    "nicknames",
    "relations",
    "sipAddresses",
    "urls",
    "userDefined",
  ]);
  assert.deepEqual(body, {
    events: [{ date: { day: 8, month: 7, year: 1835 }, type: "anniversary" }],
    fileAses: [{ value: "Lovelace, Ada" }],
    imClients: [{ protocol: "jabber", username: "ada.chat@example.com" }],
    memberships: [
      {
        contactGroupMembership: {
          contactGroupResourceName: "contactGroups/myContacts",
        },
      },
      {
        contactGroupMembership: {
          contactGroupResourceName: "contactGroups/f1",
        },
      },
    ],
    names: [
      {
        familyName: "Lovelace",
        givenName: "Ada",
        honorificPrefix: "Countess",
        honorificSuffix: "of Lovelace",
        phoneticGivenName: "AY-da",
      },
    ],
    nicknames: [{ value: "Enchantress of Numbers" }],
    relations: [{ person: "William King", type: "spouse" }],
    sipAddresses: [{ type: "work", value: "sip:ada@example.com" }],
    urls: [{ value: "https://example.com/ada" }],
    userDefined: [{ key: "Team", value: "Engines" }],
  });
});

await test("a contact read with every field shows each of them", () => {
  const person = Schema.decodeUnknownSync(GooglePerson)({
    events: [{ date: { day: 8, month: 7 }, type: "anniversary" }],
    fileAses: [{ value: "Lovelace, Ada" }],
    imClients: [{ protocol: "jabber", type: "work", username: "ada" }],
    memberships: [
      {
        contactGroupMembership: {
          contactGroupResourceName: "contactGroups/f1",
        },
      },
    ],
    names: [
      {
        displayName: "Ada Lovelace",
        familyName: "Lovelace",
        givenName: "Ada",
        honorificPrefix: "Countess",
      },
    ],
    nicknames: [{ value: "Enchantress" }],
    relations: [{ person: "William King", type: "spouse" }],
    resourceName: "people/c1",
    sipAddresses: [{ value: "sip:ada@example.com" }],
    urls: [{ type: "blog", value: "https://example.com/ada" }],
    userDefined: [{ key: "Team", value: "Engines" }],
  });
  const details = detailsOf(person);
  assert.deepEqual(
    {
      chat: details.chat,
      custom_fields: details.custom_fields,
      events: details.events,
      file_as: details.file_as,
      internet_calls: details.internet_calls,
      labels: details.labels,
      name_parts: details.name_parts,
      nicknames: details.nicknames,
      relations: details.relations,
      websites: details.websites,
    },
    {
      chat: [{ protocol: "jabber", type: "work", username: "ada" }],
      custom_fields: [{ key: "Team", value: "Engines" }],
      events: [{ date: "--07-08", type: "anniversary" }],
      file_as: "Lovelace, Ada",
      internet_calls: [{ type: null, value: "sip:ada@example.com" }],
      labels: ["contactGroups/f1"],
      name_parts: {
        family: "Lovelace",
        given: "Ada",
        middle: null,
        phonetic_family: null,
        phonetic_given: null,
        phonetic_middle: null,
        prefix: "Countess",
        suffix: null,
      },
      nicknames: ["Enchantress"],
      relations: [{ person: "William King", type: "spouse" }],
      websites: [{ type: "blog", value: "https://example.com/ada" }],
    }
  );
});

const saved = (id: string, etag: string) => ({
  metadata: { sources: [{ etag, id, type: "CONTACT" }] },
  names: [{ displayName: `Person ${id}` }],
  resourceName: `people/c${id}`,
});
const reads =
  (otherwise: (sent: Sent) => Answer) =>
  (sent: Sent): Answer => {
    const id = /^\/v1\/people\/c(?<id>\w+)$/u.exec(sent.path)?.groups?.id;
    return sent.method === "GET" && id !== undefined
      ? { body: saved(id, `e${id}`), status: 200 }
      : otherwise(sent);
  };

await test("an update reads only the contact's own data, so a profile never adds a second name", async () => {
  const { run, sent } = withConnect(
    functions(),
    reads(() => ({ body: saved("7", "e8"), status: 200 }))
  );
  await run(
    call(updatePerson, { nicknames: ["Ace"], resource_name: "people/c7" })
  );
  assert.equal(sent[0]?.query?.sources, "READ_SOURCE_TYPE_CONTACT");
});

await test("Google's own refusal of a change made since the read is Changed", async () => {
  const { run } = withConnect(
    functions(),
    reads(() => ({
      body: {
        error: {
          code: 400,
          message:
            "Request person.etag is different than the current person.etag.",
          status: "FAILED_PRECONDITION",
        },
      },
      status: 400,
    }))
  );
  const result = await run(
    call(updatePerson, { nicknames: ["Ace"], resource_name: "people/c7" })
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof Changed);
});

await test("updating many refuses one contact twice, and leaves out a contact that changes nothing", async () => {
  const { run, sent } = withConnect(
    functions(),
    reads(() => ({
      body: {
        updateResult: {
          "people/c1": { person: saved("1", "x") },
        },
      },
      status: 200,
    }))
  );
  const twice = await run(
    call(updatePeople, {
      contacts: [
        { nicknames: ["A"], resource_name: "people/c1" },
        { notes: "B", resource_name: "people/c1" },
      ],
    })
  );
  assert.ok(twice._tag === "Failure");
  assert.equal(sent.length, 0);
  const result = await run(
    call(updatePeople, {
      contacts: [
        { nicknames: ["A"], resource_name: "people/c1" },
        { resource_name: "people/c2" },
      ],
    })
  );
  assert.ok(result._tag === "Success");
  const batch = sent.find(
    (each) => each.path === "/v1/people:batchUpdateContacts"
  );
  assert.deepEqual(batch?.body, {
    contacts: {
      "people/c1": { ...saved("1", "e1"), nicknames: [{ value: "A" }] },
    },
    readMask: DETAIL_FIELDS,
    updateMask: "nicknames",
  });
  assert.deepEqual(
    result.success.people.map((each) => each.resource_name).toSorted(),
    ["people/c1", "people/c2"]
  );
});

await test("reading many fails on a refusal other than an unknown name", async () => {
  const { run } = withConnect(functions(), {
    body: { error: { code: 429, message: "Quota exceeded." } },
    status: 429,
  });
  const people = await run(call(getPeople, { resource_names: ["people/c1"] }));
  const groups = await run(
    call(getGroups, { resource_names: ["contactGroups/a1"] })
  );
  assert.ok(
    people._tag === "Failure" && people.failure instanceof ServiceRefused
  );
  assert.ok(
    groups._tag === "Failure" && groups.failure instanceof ServiceRefused
  );
});

await test("changing members asks for between 1 and 1000 names", async () => {
  const { run, sent } = withConnect(functions(), { body: {}, status: 200 });
  const none = await run(call(modifyMembers, { group: "contactGroups/a1" }));
  const tooMany = await run(
    call(modifyMembers, {
      add: Array.from({ length: 1001 }, (_, index) => `people/c${index}`),
      group: "contactGroups/a1",
    })
  );
  assert.ok(none._tag === "Failure" && tooMany._tag === "Failure");
  assert.deepEqual(sent, []);
});
