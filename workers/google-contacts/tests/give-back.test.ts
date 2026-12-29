// Every part of a contact that Google lets a change write comes back in `before` as the function
// takes it, and giving it again writes what was there; what could not be put back is not replaced.
import assert from "node:assert/strict";

import { ServiceUnavailable } from "connect/service";
import { withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  getPerson,
  PartNotKept,
  updatePeople,
  updatePerson,
} from "../src/contracts.ts";
import type { ContactFields } from "../src/contracts.ts";
import { functions } from "./support.ts";

type Json = typeof Schema.Json.Type;
type Fields = Readonly<Record<string, readonly Json[]>>;

const MAIN = { metadata: { sourcePrimary: true } };
const GROUP = {
  contactGroupMembership: {
    contactGroupResourceName: "contactGroups/myContacts",
  },
};

/** All there is to a contact, each entry with every part Google's page calls writable. */
const WHOLE = {
  addresses: [
    {
      city: "Springfield",
      country: "Exampleland",
      countryCode: "US",
      extendedAddress: "Apartment 4",
      formattedValue: "Example Street 1, Springfield",
      poBox: "12",
      postalCode: "12345",
      region: "EX",
      streetAddress: "Example Street 1",
      type: "home",
    },
    { ...MAIN, formattedValue: "Only in one piece" },
  ],
  biographies: [{ contentType: "TEXT_HTML", value: "<b>Likes</b> engines" }],
  birthdays: [{ date: { day: 10, month: 12 }, text: "10 December" }],
  emailAddresses: [
    { displayName: "Ada L.", type: "work", value: "ada@example.com" },
  ],
  events: [{ date: { year: 1843 }, type: "paper" }],
  imClients: [{ protocol: "jabber", type: "home", username: "ada" }],
  memberships: [GROUP],
  names: [
    {
      familyName: "Lovelace",
      givenName: "Ada",
      honorificPrefix: "Countess",
      honorificSuffix: "I",
      middleName: "King",
      phoneticFamilyName: "LUV-lace",
      phoneticFullName: "AY-da LUV-lace",
      phoneticGivenName: "AY-da",
      phoneticHonorificPrefix: "KOWN-tess",
      phoneticHonorificSuffix: "one",
      phoneticMiddleName: "KING",
      unstructuredName: "Countess Ada King Lovelace I",
    },
  ],
  nicknames: [{ type: "ALTERNATE_NAME", value: "Enchantress" }],
  organizations: [
    {
      costCenter: "7",
      current: false,
      department: "Engines",
      domain: "example.com",
      endDate: { month: 11, year: 1852 },
      fullTimeEquivalentMillipercent: 50_000,
      jobDescription: "Writes programs",
      location: "London",
      name: "Analytical",
      phoneticName: "an-a-LIT-i-cal",
      startDate: { day: 5, month: 6, year: 1833 },
      symbol: "AE",
      title: "Programmer",
      type: "work",
    },
  ],
  phoneNumbers: [{ type: "mobile", value: "+1 555 0100" }],
  relations: [{ person: "William King", type: "spouse" }],
  sipAddresses: [{ type: "work", value: "sip:ada@example.com" }],
  urls: [{ type: "blog", value: "https://example.com" }],
  userDefined: [{ value: "Without a label" }, { key: "Team", value: "One" }],
} as const satisfies Fields;

/** What Google adds to an entry when it is read, and nobody can write. */
const READ_ONLY = {
  canonicalForm: "+15550100",
  formattedProtocol: "Jabber",
  formattedType: "Work",
};
const SOURCE = { primary: true, source: { id: "1", type: "CONTACT" } };

const partsOf = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.Json)
);

/** An entry as Google answers a read of it. */
const entryRead = (field: string, entry: Json): Json => {
  const { metadata = {}, ...parts } = partsOf(entry);
  const read = {
    ...parts,
    ...READ_ONLY,
    metadata: { ...SOURCE, ...partsOf(metadata) },
  };
  return field === "names" ? { ...read, displayName: "Ada Lovelace" } : read;
};

const isRead = ({ method }: Sent) => method === "GET";
const contact = (fields: Fields, resourceName = "people/c7") => ({
  metadata: { sources: [{ etag: "e1", id: "1", type: "CONTACT" }] },
  resourceName,
  ...Object.fromEntries(
    Object.entries(fields).map(([field, entries]) => [
      field,
      entries.map((entry) => entryRead(field, entry)),
    ])
  ),
});
const google = (fields: Fields) => (): Answer => ({
  body: contact(fields),
  status: 200,
});

type Field = keyof typeof WHOLE;

/** A change of each field, by what Google calls it. */
const CHANGES: readonly (readonly [Field, ContactFields])[] = [
  ["addresses", { addresses: [] }],
  ["biographies", { notes: "New" }],
  ["birthdays", { birthday: null }],
  ["emailAddresses", { emails: [] }],
  ["events", { events: [] }],
  ["imClients", { chat: [] }],
  ["memberships", { labels: ["contactGroups/myContacts"] }],
  ["names", { name: { given: "Augusta" } }],
  ["nicknames", { nicknames: [] }],
  ["organizations", { organizations: [] }],
  ["phoneNumbers", { phones: [] }],
  ["relations", { relations: [] }],
  ["sipAddresses", { internet_calls: [] }],
  ["urls", { websites: [] }],
  ["userDefined", { custom_fields: [] }],
];
const changeOf = (field: Field) =>
  CHANGES.find(([each]) => each === field)?.[1] ?? {};

/** What is written when a change of `field` is undone with what its answer hands back. */
const givenBack = async (field: Field, fields: Fields) => {
  const { run, sent } = withConnect(functions(), google(fields));
  const id = { resource_name: "people/c7" };
  const changed = await run(call(updatePerson, { ...id, ...changeOf(field) }));
  assert.ok(changed._tag === "Success", `${field} ${JSON.stringify(changed)}`);
  const undone = await run(
    call(updatePerson, { ...id, ...changed.success.before })
  );
  assert.ok(undone._tag === "Success", `${field} ${JSON.stringify(undone)}`);
  const last = sent.findLast((each) => !isRead(each));
  assert.equal(last?.query?.updatePersonFields, field);
  return partsOf(last.body)[field];
};

test("every part of every field is written back as it was", async () => {
  assert.equal(CHANGES.length, Object.keys(WHOLE).length);
  for (const [field] of CHANGES) {
    // oxlint-disable-next-line no-await-in-loop -- one field after the other.
    assert.deepEqual(await givenBack(field, WHOLE), WHOLE[field], field);
  }
});

test("a field that held nothing is emptied again", async () => {
  for (const field of [
    "names",
    "birthdays",
    "biographies",
    "addresses",
  ] as const) {
    assert.deepEqual(
      // oxlint-disable-next-line no-await-in-loop -- one field after the other.
      await givenBack(field, { memberships: [GROUP] }),
      [],
      field
    );
  }
});

test("a birthday in words alone, and zeros for what is not known, go back too", async () => {
  assert.deepEqual(
    await givenBack("birthdays", { birthdays: [{ text: "in spring" }] }),
    [{ text: "in spring" }]
  );
  assert.deepEqual(
    await givenBack("events", {
      events: [{ date: { day: 0, month: 0, year: 1843 }, type: "paper" }],
    }),
    [{ date: { year: 1843 }, type: "paper" }]
  );
});

test("what could not be put back is not replaced, and is named", async () => {
  for (const [field, entries, parts] of [
    [
      "addresses",
      [{ city: "Shelbyville", planet: "Earth" }],
      ["addresses: planet"],
    ],
    [
      "names",
      [{ givenName: "A" }, { givenName: "B" }],
      ["name: more than one"],
    ],
    ["biographies", [{ contentType: "TEXT_NEW", value: "x" }], ["notes"]],
    ["phoneNumbers", [{ type: "work" }], ["phones"]],
    ["memberships", [], ["labels"]],
    ["names", [{ displayName: "Ada" }], ["name: displayName"]],
    [
      "memberships",
      [GROUP, { contactGroupMembership: { contactGroupId: "a1" } }],
      ["labels: a group without a name"],
    ],
  ] as const) {
    const { run, sent } = withConnect(
      functions(),
      google({ ...WHOLE, [field]: entries })
    );
    const change = { ...changeOf(field), resource_name: "people/c7" };
    // oxlint-disable-next-line no-await-in-loop -- one field after the other.
    const results = await Promise.all([
      run(call(updatePerson, change)),
      run(call(updatePeople, { contacts: [change] })),
    ]);
    for (const result of results) {
      assert.ok(
        result._tag === "Failure" && result.failure instanceof PartNotKept,
        `${field} ${JSON.stringify(result)}`
      );
      assert.deepEqual(result.failure.parts, parts);
      assert.equal(result.failure.resource_name, "people/c7");
      assert.match(result.failure.message, /Nothing was changed/u);
    }
    assert.ok(sent.every(isRead), field);
    // The same part in a field the change leaves alone is in nobody's way.
    // oxlint-disable-next-line no-await-in-loop -- one field after the other.
    const other = await run(
      call(updatePerson, { nicknames: [], resource_name: "people/c7" })
    );
    assert.equal(other._tag, "Success", field);
  }
});

test("what an update of several hands back is given again as it is", async () => {
  const { run, sent } = withConnect(functions(), (asked) =>
    isRead(asked)
      ? {
          body: contact(WHOLE, asked.path.slice("/v1/".length)),
          status: 200,
        }
      : { body: { updateResult: {} }, status: 200 }
  );
  const contacts = [
    { phones: [], resource_name: "people/c1" },
    { name: null, notes: "New", resource_name: "people/c2" },
  ];
  const changed = await run(call(updatePeople, { contacts }));
  assert.ok(changed._tag === "Success", JSON.stringify(changed));
  const undone = await run(
    call(updatePeople, { contacts: changed.success.before })
  );
  assert.ok(undone._tag === "Success", JSON.stringify(undone));
  const written = partsOf(
    partsOf(sent.findLast((each) => !isRead(each))?.body).contacts
  );
  assert.deepEqual(
    partsOf(written["people/c1"]).phoneNumbers,
    WHOLE.phoneNumbers
  );
  const second = partsOf(written["people/c2"]);
  assert.deepEqual(second.names, WHOLE.names);
  assert.deepEqual(second.biographies, WHOLE.biographies);
});

test("a contact of the person's own organization keeps its labels", async () => {
  const domain = { domainMembership: { inViewerDomain: true } };
  assert.deepEqual(
    await givenBack("memberships", { memberships: [GROUP, domain] }),
    [GROUP]
  );
});

test("reading a contact shows the parts a change would have to send along", async () => {
  const { run } = withConnect(functions(), google(WHOLE));
  const result = await run(call(getPerson, { resource_name: "people/c7" }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { addresses, custom_fields, emails, name_parts, organizations } =
    result.success;
  // Its main one first.
  const [, home] = addresses;
  assert.equal(home?.extended, "Apartment 4");
  assert.equal(home.po_box, "12");
  assert.equal(home.country_code, "US");
  assert.equal(emails[0]?.display_name, "Ada L.");
  assert.equal(name_parts?.phonetic_full, "AY-da LUV-lace");
  assert.equal(organizations[0]?.start_date, "1833-06-05");
  assert.equal(organizations[0].end_date, "1852-11");
  assert.equal(organizations[0].current, false);
  assert.equal(custom_fields[0]?.key, "");
});

test("a batch that certainly was not sent fails, and no contact is said to be unknown", async () => {
  const { run, sent } = withConnect(functions(), (asked) =>
    isRead(asked)
      ? {
          body: contact(WHOLE, asked.path.slice("/v1/".length)),
          status: 200,
        }
      : new ServiceUnavailable({
          not_sent: true,
          reason: "Google Contacts did not answer: it could not be reached",
          service: "google-contacts",
        })
  );
  const result = await run(
    call(updatePeople, {
      contacts: [{ phones: [], resource_name: "people/c1" }],
    })
  );
  assert.ok(result._tag === "Failure", JSON.stringify(result));
  assert.equal(result.failure._tag, "ServiceUnavailable");
  assert.equal(sent.filter((asked) => !isRead(asked)).length, 1);
});

test("a batch refused as a whole, or without an answer, still says what was there", async () => {
  for (const [body, status, failure, code] of [
    [
      { error: { code: 400, status: "FAILED_PRECONDITION" } },
      400,
      "ServiceRefused",
      "FAILED_PRECONDITION",
    ],
    [{ error: { code: 503 } }, 503, "ServiceRefused", "other"],
    ["?", 200, "UnexpectedAnswer", null],
  ] as const) {
    const { run } = withConnect(functions(), (asked) =>
      isRead(asked)
        ? {
            body: contact(WHOLE, asked.path.slice("/v1/".length)),
            status: 200,
          }
        : { body, status }
    );
    const names = ["people/c1", "people/c2"];
    // oxlint-disable-next-line no-await-in-loop -- one answer after the other.
    const result = await run(
      call(updatePeople, {
        contacts: names.map((resource_name) => ({ phones: [], resource_name })),
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(result.success.batch_failure, {
      code,
      failure,
      status: status === 200 ? null : status,
    });
    assert.deepEqual(result.success.unknown, names);
    assert.deepEqual(result.success.people, []);
    assert.deepEqual(
      result.success.before,
      names.map((resource_name) => ({
        phones: [{ main: false, type: "mobile", value: "+1 555 0100" }],
        resource_name,
      }))
    );
  }
});
