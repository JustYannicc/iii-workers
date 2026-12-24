// A change of a contact keeps what it does not name: an entry is laid over the one it stands for,
// null takes a part away, and what nobody could tell is refused by name. Google here keeps what it is
// sent, as the real one does, so an undo is held against what the change left.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import type { Sent } from "connect/testing";
import { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { PartsNotNamed, updatePeople, updatePerson } from "../src/contracts.ts";
import type { ContactFields } from "../src/contracts.ts";
import { functions } from "./support.ts";

type Json = typeof Schema.Json.Type;
type Fields = Readonly<Record<string, Json>>;
const fieldsOf = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.Json)
);

const NAME = { familyName: "Lovelace", givenName: "Ada" };
const JOB = {
  costCenter: "7",
  department: "Engines",
  endDate: { year: 1852 },
  jobDescription: "Writes programs",
  location: "London",
  name: "Analytical",
  startDate: { month: 6, year: 1833 },
  title: "Programmer",
};
const HOME = {
  city: "Springfield",
  country: "Exampleland",
  countryCode: "US",
  extendedAddress: "Apartment 4",
  poBox: "12",
  streetAddress: "Example Street 1",
  type: "home",
};
const ADA = {
  addresses: [{ ...HOME, formattedValue: "Example Street 1, Springfield" }],
  birthdays: [{ date: { day: 10, month: 12, year: 1815 } }],
  emailAddresses: [
    {
      displayName: "Ada L.",
      metadata: { sourcePrimary: true },
      type: "work",
      value: "ada@example.com",
    },
    { type: "home", value: "al@example.org" },
  ],
  names: [{ ...NAME, unstructuredName: "Ada Lovelace" }],
  organizations: [JOB],
  phoneNumbers: [{ type: "mobile", value: "+1 555 0100" }],
} as const satisfies Fields;

/** One contact at Google, which keeps what each change sends. */
const book = (fields: Fields) => {
  let now = fields;
  const answer = () => ({
    metadata: { sources: [{ etag: "e1", id: "1", type: "CONTACT" }] },
    resourceName: "people/c7",
    ...now,
  });
  const google = ({ body, method, query }: Sent) => {
    if (method === "PATCH") {
      const sent = fieldsOf(body);
      const mask = String(query?.updatePersonFields).split(",");
      now = {
        ...now,
        ...Object.fromEntries(mask.map((each) => [each, sent[each] ?? []])),
      };
    }
    return { body: answer(), status: 200 };
  };
  const { run, sent } = withConnect(functions(), google);
  const change = async (input: ContactFields) =>
    await run(call(updatePerson, { ...input, resource_name: "people/c7" }));
  return { change, now: () => now, run, sent };
};

/** The contact after a change, held to come back whole by its undo. */
const changed = async (
  field: string,
  input: ContactFields,
  fields: Fields = ADA
) => {
  const { change, now } = book(fields);
  const result = await change(input);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const after = now()[field];
  const undone = await change(result.success.before);
  assert.ok(undone._tag === "Success", JSON.stringify(undone));
  assert.deepEqual(now(), fields, JSON.stringify(input));
  return after;
};

test("a first name alone leaves the surname, and null takes it away", async () => {
  assert.deepEqual(await changed("names", { name: { given: "Augusta" } }), [
    { familyName: "Lovelace", givenName: "Augusta" },
  ]);
  assert.deepEqual(await changed("names", { name: { family: null } }), [
    { givenName: "Ada" },
  ]);
  assert.deepEqual(
    await changed("names", { name: { phonetic_given: "AY-da" } }),
    [{ ...NAME, phoneticGivenName: "AY-da", unstructuredName: "Ada Lovelace" }]
  );
  // The whole name as one text is every part of it.
  assert.deepEqual(await changed("names", { name: { unstructured: "Al" } }), [
    { unstructuredName: "Al" },
  ]);
});

test("a job keeps its dates, place and description when its title changes, and its company names it", async () => {
  const promoted = [{ ...JOB, title: "Director" }];
  assert.deepEqual(
    await changed("organizations", {
      organizations: [{ name: "Analytical", title: "Director" }],
    }),
    promoted
  );
  // Known by its title where no company is given.
  assert.deepEqual(
    await changed("organizations", {
      organizations: [{ department: "Looms", title: "Programmer" }],
    }),
    [{ ...JOB, department: "Looms" }]
  );
  const { endDate: _, ...back } = JOB;
  assert.deepEqual(
    await changed("organizations", {
      organizations: [{ end_date: null, name: "Analytical" }],
    }),
    [back]
  );
  // A second job beside it is a new one.
  assert.deepEqual(
    await changed("organizations", {
      organizations: [{ name: "Analytical" }, { name: "Example Mills" }],
    }),
    [JOB, { name: "Example Mills" }]
  );
});

test("an address keeps its flat, box and country code, and Google puts its text together anew", async () => {
  assert.deepEqual(
    await changed("addresses", {
      addresses: [{ postal_code: "12345", street: "Example Street 1" }],
    }),
    [{ ...HOME, postalCode: "12345" }]
  );
});

test("an email keeps its label, its name and the mark of the main one", async () => {
  assert.deepEqual(
    await changed("emailAddresses", {
      emails: [{ value: "Ada@example.com" }, { value: "al@example.org" }],
    }),
    [
      {
        displayName: "Ada L.",
        metadata: { sourcePrimary: true },
        type: "work",
        value: "Ada@example.com",
      },
      { type: "home", value: "al@example.org" },
    ]
  );
  const other = await changed("emailAddresses", {
    emails: [
      { value: "ada@example.com" },
      { main: true, value: "al@example.org" },
    ],
  });
  assert.deepEqual(other, [
    { displayName: "Ada L.", type: "work", value: "ada@example.com" },
    {
      metadata: { sourcePrimary: true },
      type: "home",
      value: "al@example.org",
    },
  ]);
});

test("a birthday keeps its year", async () => {
  assert.deepEqual(
    await changed("birthdays", { birthday: { day: 11, month: 12 } }),
    [{ date: { day: 11, month: 12, year: 1815 } }]
  );
  assert.deepEqual(
    await changed("birthdays", {
      birthday: { day: 11, month: 12, year: null },
    }),
    [{ date: { day: 11, month: 12 } }]
  );
});

test("a list given is all of that field: what is left out goes, and comes back by the undo", async () => {
  assert.deepEqual(await changed("emailAddresses", { emails: [] }), []);
  assert.deepEqual(await changed("organizations", { organizations: [] }), []);
  assert.deepEqual(
    await changed("phoneNumbers", { phones: [{ value: "+1 555 0101" }] }),
    [{ value: "+1 555 0101" }]
  );
  assert.deepEqual(
    await changed("addresses", {
      addresses: [
        {
          country_code: null,
          extended: "2nd floor",
          po_box: null,
          street: "Example Street 9",
        },
      ],
    }),
    [{ extendedAddress: "2nd floor", streetAddress: "Example Street 9" }]
  );
});

const REFUSED = [
  [
    { organizations: [{ name: "Example Mills" }] },
    [
      "organizations: cost_center",
      "organizations: end_date",
      "organizations: job_description",
      "organizations: location",
      "organizations: start_date",
    ],
  ],
  [
    { addresses: [{ extended: "2nd floor", street: "Example Street 9" }] },
    ["addresses: country_code", "addresses: po_box"],
  ],
  [{ emails: [{ value: "new@example.com" }] }, ["emails: display_name"]],
] as const satisfies readonly (readonly [ContactFields, readonly string[]])[];

test("another entry in the place of one with parts nobody named is refused, for one contact and for many", async () => {
  for (const [input, parts] of REFUSED) {
    const { change, run, sent } = book(ADA);
    // oxlint-disable-next-line no-await-in-loop -- one change after the other.
    const results = await Promise.all([
      change(input),
      run(
        call(updatePeople, {
          contacts: [{ ...input, resource_name: "people/c7" }],
        })
      ),
    ]);
    for (const result of results) {
      assert.ok(
        result._tag === "Failure" && result.failure instanceof PartsNotNamed,
        JSON.stringify(result)
      );
      assert.deepEqual(result.failure.parts, parts);
      assert.match(result.failure.message, /Nothing was changed/u);
    }
    assert.ok(sent.every(({ method }) => method === "GET"));
  }
});

test("a name or an address held as one text alone is not lost to a part of it", async () => {
  const only = {
    ...ADA,
    names: [{ unstructuredName: "Ada Lovelace" }],
  };
  const { change, sent } = book(only);
  const result = await change({ name: { given: "Augusta" } });
  assert.ok(
    result._tag === "Failure" && result.failure instanceof PartsNotNamed
  );
  assert.deepEqual(result.failure.parts, ["name: unstructured"]);
  assert.ok(sent.every(({ method }) => method === "GET"));
  assert.deepEqual(
    await changed(
      "names",
      { name: { given: "Augusta", unstructured: null } },
      only
    ),
    [{ givenName: "Augusta" }]
  );
});

test("of two entries that are alike none is taken for the other", async () => {
  const { change } = book({
    ...ADA,
    organizations: [JOB, { ...JOB, location: "Paris" }],
  });
  const result = await change({ organizations: [{ name: "Analytical" }] });
  assert.ok(
    result._tag === "Failure" && result.failure instanceof PartsNotNamed
  );
});
