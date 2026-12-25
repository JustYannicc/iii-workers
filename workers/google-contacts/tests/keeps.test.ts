// A change of a contact keeps what it does not name: an entry is laid over the one it stands for,
// null takes a part away, and what the call leaves open is refused by name. Google here keeps what it is
// sent, as the real one does, so an undo is held against what the change left.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import type { Sent } from "connect/testing";
import { Schema } from "effect";
import { call } from "iii-effect";
import { defineFunction } from "iii-effect/contract";
import { test } from "vitest";

import { bodyOf, heldBy } from "../src/body.ts";
import {
  ContactFields,
  FieldNotTaken,
  getPerson,
  PartsNotNamed,
  updatePeople,
  updatePerson,
} from "../src/contracts.ts";
import { keeping } from "../src/keeps.ts";
import { functions } from "./support.ts";

type Json = typeof Schema.Json.Type;
type Fields = Readonly<Record<string, Json>>;
const fieldsOf = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.Json)
);

const fieldsIn = Schema.decodeUnknownSync(ContactFields);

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

const entriesOf = Schema.decodeUnknownSync(
  Schema.Array(Schema.Record(Schema.String, Schema.Json))
);
/** An entry as Google answers it: with whose it is. */
const answered = (type: string, entry: Fields) => ({
  ...entry,
  metadata: { ...fieldsOf(entry.metadata ?? {}), source: { id: "1", type } },
});

/** One contact at Google, which keeps what each change sends; `profile` is that of the same person. */
const book = (fields: Fields, profile: Fields = {}) => {
  let now = fields;
  // A change reads the contact's own entries, anything else those of its profile first.
  const answer = (isOwn: boolean) => ({
    metadata: { sources: [{ etag: "e1", id: "1", type: "CONTACT" }] },
    resourceName: "people/c7",
    ...Object.fromEntries(
      Object.keys(now).map((field) => [
        field,
        [
          ...entriesOf(isOwn ? [] : (profile[field] ?? [])).map((entry) =>
            answered("PROFILE", entry)
          ),
          ...entriesOf(now[field]).map((entry) => answered("CONTACT", entry)),
        ],
      ])
    ),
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
    return {
      body: answer(
        method === "PATCH" || query?.sources === "READ_SOURCE_TYPE_CONTACT"
      ),
      status: 200,
    };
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
  // The whole name as one text is every part of it, so it says what becomes of them.
  assert.deepEqual(
    await changed("names", {
      name: { family: null, given: null, unstructured: "Al" },
    }),
    [{ unstructuredName: "Al" }]
  );
});

const since = (year: number, name: string) => ({
  name,
  startDate: { year },
});

const acme = (title: string, more: Fields = {}) => ({
  name: "Acme",
  title,
  ...more,
});

const inStreet = (city: string, more: Fields = {}) => ({
  city,
  streetAddress: "Main St 1",
  ...more,
});

/** The change as a caller without its types makes it, such as an agent. */
const untyped = defineFunction({
  description: updatePerson.description,
  error: updatePerson.error,
  id: updatePerson.id,
  input: Schema.Record(Schema.String, Schema.Json),
  output: updatePerson.output,
});

const withMain = (main: boolean) => ({
  emails: [{ value: "ada@example.com" }, { main, value: "al@example.org" }],
});

const OLD_JOB = { department: "Eng", name: "Old Co", title: "CTO" };
const FLAT = {
  city: "A",
  country: "United States",
  postalCode: "1000",
  streetAddress: "Main St 1",
  type: "home",
};
const open = (
  field: string,
  known_by: string | null,
  parts: readonly string[],
  entry: number | null = 1
) => ({ entry, field, known_by, parts });

/** The refusal of a change, alike for one contact and for many, with nothing written. */
const refused = async (input: ContactFields, fields: Fields = ADA) => {
  const { change, run, sent } = book(fields);
  const [one, many] = [
    await change(input),
    await run(
      call(updatePeople, {
        contacts: [{ ...input, resource_name: "people/c7" }],
      })
    ),
  ];
  assert.ok(
    one._tag === "Failure" && one.failure instanceof PartsNotNamed,
    JSON.stringify([input, one])
  );
  assert.ok(many._tag === "Failure" && many.failure instanceof PartsNotNamed);
  assert.deepEqual(many.failure.entries, one.failure.entries);
  assert.ok(sent.every(({ method }) => method === "GET"));
  return one.failure;
};

test("the only job or address, given without its company or street, keeps all it does not name", async () => {
  assert.deepEqual(
    await changed(
      "organizations",
      { organizations: [{ title: "Director" }] },
      { ...ADA, organizations: [OLD_JOB] }
    ),
    [{ ...OLD_JOB, title: "Director" }]
  );
  assert.deepEqual(
    await changed(
      "addresses",
      { addresses: [{ postal_code: "9999" }] },
      { ...ADA, addresses: [FLAT] }
    ),
    [{ ...FLAT, postalCode: "9999" }]
  );
  assert.deepEqual(
    await changed("organizations", {
      organizations: [{ end_date: null, name: "Analytical", title: "Lead" }],
    }),
    [{ ...JOB, endDate: undefined, title: "Lead" }].map(
      ({ endDate: _, ...job }) => job
    )
  );
  // One of several has to say which it is.
  const two = {
    ...ADA,
    organizations: [OLD_JOB, { ...OLD_JOB, name: "Mill" }],
  };
  const failure = await refused(
    { organizations: [{ title: "Director" }] },
    two
  );
  assert.deepEqual(failure.entries, [
    open("organizations", "name", ["department", "name"]),
    open("organizations", "name", ["department", "name"], 2),
  ]);
});

const OTHERS = {
  events: [{ date: { year: 1843 }, type: "paper" }],
  imClients: [{ protocol: "jabber", type: "home", username: "ada" }],
  nicknames: [{ type: "MAIDEN_NAME", value: "Byron" }],
  relations: [{ person: "William King", type: "spouse" }],
  sipAddresses: [{ type: "work", value: "sip:ada@example.com" }],
  urls: [
    {
      metadata: { sourcePrimary: true },
      type: "blog",
      value: "https://example.com",
    },
  ],
  userDefined: [{ key: "Team", value: "One" }],
} as const satisfies Fields;
const COMES_WITHOUT = [
  [
    { addresses: [{ city: "A", street: "Main St 2" }] },
    open("addresses", "street", ["country", "postal_code", "type"]),
  ],
  [
    { custom_fields: [{ value: "Two" }] },
    open("custom_fields", "value", ["key"]),
  ],
  [
    { phones: [{ value: "+15550100" }, { value: "+1 555 0199" }] },
    open("phones", "value", ["type"]),
  ],
  [
    { relations: [{ person: "William Lovelace" }] },
    open("relations", "person", ["type"]),
  ],
  [{ events: [{ date: { year: 1844 } }] }, open("events", "date", ["type"])],
  [
    { chat: [{ username: "ada2" }] },
    open("chat", "username", ["protocol", "type"]),
  ],
  [{ nicknames: ["Ace"] }, open("nicknames", "value", ["type"])],
  [
    { websites: [{ value: "https://example.org" }] },
    open("websites", "value", ["type"]),
  ],
  [
    { internet_calls: [{ value: "sip:al@example.com" }] },
    open("internet_calls", "value", ["type"]),
  ],
  [
    { emails: [{ value: "new@example.com" }, { value: "al@example.org" }] },
    open("emails", "value", ["display_name", "main", "type"]),
  ],
] as const;

test("an entry in the place of another speaks of every part that one has, or nothing is written", async () => {
  const fields = { ...ADA, ...OTHERS, addresses: [FLAT] };
  for (const [input, entry] of COMES_WITHOUT) {
    // oxlint-disable-next-line no-await-in-loop -- one change after the other.
    const failure = await refused(input, fields);
    assert.deepEqual(failure.entries, [entry], JSON.stringify(input));
  }
  assert.deepEqual(
    await changed("phoneNumbers", {
      phones: [{ type: "mobile", value: "+15550100" }],
    }),
    [{ type: "mobile", value: "+15550100" }]
  );
  // Each of those that come: one does not speak for the other.
  const failure = await refused(
    {
      organizations: [{ name: "C", start_date: { year: 2010 } }, { name: "D" }],
    },
    { ...ADA, organizations: [since(2001, "A"), since(2005, "B")] }
  );
  assert.deepEqual(failure.entries, [
    open("organizations", "name", ["start_date"]),
    open("organizations", "name", ["start_date"], 2),
  ]);
});

test("a refusal says which entry and which parts, and never what they hold", async () => {
  const { message } = await refused({ emails: [{ value: "new@example.com" }] });
  assert.match(
    message,
    /emails, entry 1, known by its value: display_name, main, type; emails, entry 2/u
  );
  assert.doesNotMatch(message, /ada@|Ada L\.|work/u);
});

test("an entry left out goes, one more comes, and capitals make no other entry", async () => {
  assert.deepEqual(await changed("emailAddresses", { emails: [] }), []);
  assert.deepEqual(
    await changed("emailAddresses", { emails: [{ value: "AL@example.org" }] }),
    [{ type: "home", value: "AL@example.org" }]
  );
  const more = await changed("organizations", {
    organizations: [{ name: "Analytical" }, { name: "Example Mills" }],
  });
  assert.deepEqual(more, [JOB, { name: "Example Mills" }]);
});

test("a weaker name tells two entries apart only when it is alone among all of them", async () => {
  const jobs = {
    ...ADA,
    organizations: [
      acme("Intern", { endDate: { year: 2012 }, location: "London" }),
      acme("Director"),
    ],
  };
  const ofJobs = await refused(
    {
      organizations: [
        { name: "Acme", title: "Director" },
        { name: "Acme", title: "CEO" },
      ],
    },
    jobs
  );
  assert.deepEqual(ofJobs.entries, [
    open("organizations", "name", ["end_date", "location"]),
  ]);
  const homes = {
    ...ADA,
    addresses: [
      inStreet("A", { extendedAddress: "Flat 4", postalCode: "1000" }),
      inStreet("B"),
    ],
  };
  const ofHomes = await refused(
    {
      addresses: [
        { city: "B", street: "Main St 1" },
        { city: "C", street: "Main St 1" },
      ],
    },
    homes
  );
  assert.deepEqual(ofHomes.entries, [
    open("addresses", "street", ["extended", "postal_code"]),
  ]);
  // Both named in full, each is laid over its own.
  assert.deepEqual(
    await changed(
      "organizations",
      {
        organizations: [
          { department: "Ops", name: "Acme", title: "Director" },
          { name: "Acme", title: "Intern" },
        ],
      },
      jobs
    ),
    [acme("Director", { department: "Ops" }), jobs.organizations[0]]
  );
});

test("a birthday is one date: a changed one gives all the parts it has", async () => {
  for (const [birthday, parts] of [
    [{ month: 3, year: 1990 }, ["day"]],
    [{ year: 1990 }, ["day", "month"]],
    [{ day: 11, month: 12 }, ["year"]],
    [{ text: "in winter" }, ["day", "month", "year"]],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one change after the other.
    const failure = await refused({ birthday });
    assert.deepEqual(failure.entries, [open("birthday", null, parts, null)]);
  }
  assert.deepEqual(
    await changed("birthdays", {
      birthday: { day: 11, month: 12, year: null },
    }),
    [{ date: { day: 11, month: 12 } }]
  );
  // The same date is no change, whatever part it leaves out.
  assert.deepEqual(
    await changed("birthdays", { birthday: { day: 10, month: 12 } }),
    ADA.birthdays
  );
});

test("a country goes with its code, and another city is another address", async () => {
  const home = { ...FLAT, countryCode: "US", region: "EX" };
  const fields = { ...ADA, addresses: [home] };
  const street = "Main St 1";
  for (const [address, parts] of [
    [{ country: "Germany", street }, ["country_code"]],
    [{ country_code: "DE", street }, ["country"]],
    [
      { city: "B" },
      ["country", "country_code", "postal_code", "region", "street", "type"],
    ],
    [
      { city: "B", country: "Germany", street },
      ["country_code", "postal_code", "region", "type"],
    ],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one change after the other.
    const failure = await refused({ addresses: [address] }, fields);
    assert.deepEqual(failure.entries, [open("addresses", "street", parts)]);
  }
  assert.deepEqual(
    await changed(
      "addresses",
      { addresses: [{ country: "Germany", country_code: "DE", street }] },
      fields
    ),
    [{ ...home, country: "Germany", countryCode: "DE" }]
  );
});

test("only naming the main one takes the mark from another", async () => {
  const [ada, al] = ADA.emailAddresses;
  assert.deepEqual(
    await changed("emailAddresses", withMain(false)),
    ADA.emailAddresses
  );
  const { metadata, ...unmarked } = ada;
  assert.deepEqual(await changed("emailAddresses", withMain(true)), [
    unmarked,
    { ...al, metadata },
  ]);
});

test("a text put together from the parts goes with them, unless it says more", async () => {
  assert.deepEqual(
    await changed("addresses", {
      addresses: [{ postal_code: "12345", street: "Example Street 1" }],
    }),
    [{ ...HOME, postalCode: "12345" }]
  );
  const own = {
    ...ADA,
    addresses: [{ ...HOME, formattedValue: "Example Street 1, ring twice" }],
    names: [{ unstructuredName: "Ada Lovelace" }],
  };
  const ofHome = await refused({ addresses: [{ postal_code: "12345" }] }, own);
  assert.deepEqual(ofHome.entries, [
    open("addresses", "street", ["formatted"]),
  ]);
  const ofName = await refused({ name: { given: "Augusta" } }, own);
  assert.deepEqual(ofName.entries, [
    open("name", null, ["unstructured"], null),
  ]);
  const whole = await refused({ name: { unstructured: "Al" } });
  assert.deepEqual(whole.entries, [
    open("name", null, ["family", "given"], null),
  ]);
});

/** An entry of each field with every part a write has for it, and another value for each part. */
const EVERY = {
  addresses: [
    {
      city: "A",
      country: "United States",
      country_code: "US",
      extended: "Flat 4",
      formatted: "Main St 1, A",
      po_box: "12",
      postal_code: "1000",
      region: "EX",
      street: "Main St 1",
      type: "home",
    },
    {
      city: "B",
      country: "Germany",
      country_code: "DE",
      extended: "Flat 5",
      formatted: "Main St 2, B",
      po_box: "13",
      postal_code: "2000",
      region: "EY",
      street: "Main St 2",
      type: "work",
    },
  ],
  birthday: [
    { day: 10, month: 12, text: "10 December", year: 1815 },
    { day: 11, month: 11, text: "in spring", year: 1816 },
  ],
  chat: [
    { protocol: "jabber", type: "home", username: "ada" },
    { protocol: "skype", type: "work", username: "al" },
  ],
  custom_fields: [
    { key: "Team", value: "One" },
    { key: "Group", value: "Two" },
  ],
  emails: [
    { display_name: "Ada L.", type: "home", value: "ada@example.com" },
    { display_name: "Al", type: "work", value: "al@example.com" },
  ],
  events: [
    { date: { year: 1843 }, type: "paper" },
    { date: { year: 1844 }, type: "talk" },
  ],
  internet_calls: [
    { type: "home", value: "sip:ada@example.com" },
    { type: "work", value: "sip:al@example.com" },
  ],
  name: [
    {
      family: "Lovelace",
      given: "Ada",
      middle: "King",
      phonetic_family: "LUV",
      phonetic_full: "AY-da LUV",
      phonetic_given: "AY-da",
      phonetic_middle: "KING",
      phonetic_prefix: "KOWN",
      phonetic_suffix: "one",
      prefix: "Countess",
      suffix: "I",
      unstructured: "Countess Ada King Lovelace I",
    },
    {
      family: "Byron",
      given: "Al",
      middle: "Noel",
      phonetic_family: "BY",
      phonetic_full: "AL BY",
      phonetic_given: "AL",
      phonetic_middle: "NO",
      phonetic_prefix: "LORD",
      phonetic_suffix: "two",
      prefix: "Lady",
      suffix: "II",
      unstructured: "Lady Al Noel Byron II",
    },
  ],
  nicknames: [
    { type: "MAIDEN_NAME", value: "Byron" },
    { type: "INITIALS", value: "AL" },
  ],
  organizations: [
    {
      cost_center: "7",
      current: false,
      department: "Eng",
      domain: "example.com",
      end_date: { year: 1852 },
      full_time_millipercent: 50_000,
      job_description: "Writes",
      location: "London",
      name: "Old Co",
      phonetic_name: "OLD",
      start_date: { year: 1833 },
      symbol: "OC",
      title: "CTO",
      type: "work",
    },
    {
      cost_center: "8",
      current: true,
      department: "Ops",
      domain: "example.org",
      end_date: { year: 1853 },
      full_time_millipercent: 100_000,
      job_description: "Reads",
      location: "Paris",
      name: "New Co",
      phonetic_name: "NEW",
      start_date: { year: 1834 },
      symbol: "NC",
      title: "CEO",
      type: "school",
    },
  ],
  phones: [
    { type: "home", value: "+1 555 0100" },
    { type: "work", value: "+1 555 0101" },
  ],
  relations: [
    { person: "William", type: "spouse" },
    { person: "Annabella", type: "mother" },
  ],
  websites: [
    { type: "home", value: "https://example.com" },
    { type: "blog", value: "https://example.org" },
  ],
} as const satisfies Readonly<Record<string, readonly [Fields, Fields]>>;
const everyOf = new Map<string, readonly [Fields, Fields]>(
  Object.entries(EVERY)
);
const SINGLES = new Set(["birthday", "name"]);
/** The texts Google puts together, which alone go without a word. */
const PUT_TOGETHER = new Set(["formatted", "unstructured"]);
/** The part each kind of entry is known by. */
const knownBy = (field: string) =>
  new Map([
    ["addresses", "street"],
    ["chat", "username"],
    ["events", "date"],
    ["organizations", "name"],
    ["relations", "person"],
  ]).get(field) ?? "value";
const same = (one: Json | undefined, other: Json | undefined) =>
  JSON.stringify(one) === JSON.stringify(other);

test("the table of parts here is that of the write itself", () => {
  const { body } = bodyOf(
    fieldsIn(
      Object.fromEntries(
        [...everyOf].map(([name, [entry]]) => [
          name,
          SINGLES.has(name) ? entry : [entry],
        ])
      )
    )
  );
  for (const [field, entries] of Object.entries(body)) {
    const { name, value } = heldBy(field, entries);
    const [entry] = everyOf.get(name) ?? [];
    assert.deepEqual(
      SINGLES.has(name) ? value : [entry],
      SINGLES.has(name) ? entry : value
    );
  }
  assert.deepEqual(
    Object.keys(EVERY).toSorted(),
    Object.keys(ContactFields.fields)
      .filter((name) => name !== "labels" && name !== "notes")
      .toSorted()
  );
});

test("no part held disappears unless the call names it or its entry is only taken out", () => {
  let checked = 0;
  for (const [name, [entry, other]] of everyOf) {
    const parts = Object.keys(entry);
    const marked: Fields = SINGLES.has(name) ? entry : { ...entry, main: true };
    const { main: _, ...third } = { ...marked, ...other };
    // Every one and every two parts given, as they are and changed.
    for (const [first, second] of parts.flatMap((a) =>
      parts.map((b) => [a, b] as const)
    )) {
      for (const from of [entry, other]) {
        const given = fieldsOf({
          [first]: from[first] ?? null,
          [second]: other[second] ?? null,
        });
        const cases: readonly (readonly [
          readonly Fields[],
          readonly Fields[],
        ])[] = SINGLES.has(name)
          ? [[[marked], [given]]]
          : [
              [[marked], [given]],
              [[marked, third], [given]],
              [
                [marked, third],
                [given, third],
              ],
              [[marked], [given, third]],
            ];
        for (const [held, asked] of cases) {
          const { open: left, value } = keeping(
            name,
            SINGLES.has(name) ? marked : [...held],
            SINGLES.has(name) ? given : [...asked],
            held.map((_entry, at) => at + 1)
          );
          const after = (Array.isArray(value) ? value : [value]).map((each) =>
            fieldsOf(each)
          );
          for (const [at, was] of held.entries()) {
            for (const part of Object.keys(was)) {
              const isThere = after.some((each) => same(each[part], was[part]));
              const isNamed = asked.some((each) => each[part] !== undefined);
              // Each entry given is another that stays, so this one is only taken out.
              const isOnlyOut = asked.every((each) =>
                held.some(
                  (stays, place) =>
                    place !== at &&
                    same(each[knownBy(name)], stays[knownBy(name)])
                )
              );
              const isOpen = left.some(
                (each) =>
                  (each.entry ?? 1) === at + 1 && each.parts.includes(part)
              );
              checked += 1;
              assert.ok(
                isThere ||
                  isNamed ||
                  isOpen ||
                  isOnlyOut ||
                  PUT_TOGETHER.has(part),
                `${name} ${part}: ${JSON.stringify([held, asked, value, left])}`
              );
            }
          }
        }
      }
    }
  }
  assert.ok(checked > 10_000, String(checked));
});

test("reading a contact shows every part and mark a refusal can name", async () => {
  const { run } = book({ ...ADA, ...OTHERS });
  const result = await run(call(getPerson, { resource_name: "people/c7" }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { emails, nicknames, websites } = result.success;
  assert.deepEqual(emails[0], {
    display_name: "Ada L.",
    main: true,
    type: "work",
    value: "ada@example.com",
  });
  assert.deepEqual(nicknames, [{ type: "MAIDEN_NAME", value: "Byron" }]);
  assert.equal(websites[0]?.main, true);
});

test("a contact's own entries come first, and a refusal counts them as they are shown", async () => {
  const [ada, al] = ADA.emailAddresses;
  const fields = { ...ADA, emailAddresses: [al, ada] };
  const { change, run } = book(fields, {
    emailAddresses: [
      {
        metadata: { primary: true, sourcePrimary: true },
        type: "other",
        value: "countess@example.com",
      },
    ],
    names: [{ givenName: "Countess", metadata: { primary: true } }],
  });
  const read = await run(call(getPerson, { resource_name: "people/c7" }));
  assert.ok(read._tag === "Success", JSON.stringify(read));
  const { emails, name_parts } = read.success;
  assert.deepEqual(
    emails.map(({ from_profile, main, value }) => [value, main, from_profile]),
    [
      ["ada@example.com", true, undefined],
      ["al@example.org", undefined, undefined],
      ["countess@example.com", undefined, true],
    ]
  );
  assert.equal(name_parts?.given, "Ada");
  // The home address corrected: it is the second shown.
  const result = await change({
    emails: [
      { value: "ada@example.com" },
      { main: false, value: "new@example.com" },
    ],
  });
  assert.ok(
    result._tag === "Failure" && result.failure instanceof PartsNotNamed,
    JSON.stringify(result)
  );
  assert.deepEqual(result.failure.entries, [
    open("emails", "value", ["type"], 2),
  ]);
});

test("a whole text given back as it was read is not given, once a part it says changes", async () => {
  const [address] = ADA.addresses;
  // What the parts say goes, and Google puts it together anew.
  assert.deepEqual(
    await changed("names", {
      name: {
        family: "Lovelace",
        given: "Augusta",
        unstructured: "Ada Lovelace",
      },
    }),
    [{ familyName: "Lovelace", givenName: "Augusta" }]
  );
  const echoed = {
    formatted: address.formattedValue,
    street: "Example Street 1",
  };
  assert.deepEqual(
    await changed("addresses", {
      addresses: [{ ...echoed, postal_code: "12345" }],
    }),
    [{ ...HOME, postalCode: "12345" }]
  );
  // Also of an address that comes in the place of another.
  const moved = await changed("addresses", {
    addresses: [
      {
        ...echoed,
        city: "Shelbyville",
        country: null,
        country_code: null,
        extended: null,
        po_box: null,
        street: "New Street 2",
        type: "home",
      },
    ],
  });
  assert.deepEqual(moved, [
    { city: "Shelbyville", streetAddress: "New Street 2", type: "home" },
  ]);
  // One that says more has to be changed or taken away.
  const own = {
    ...ADA,
    addresses: [{ ...HOME, formattedValue: "Example Street 1, ring twice" }],
    birthdays: [{ date: { day: 10, month: 12 }, text: "10 December" }],
    names: [{ ...NAME, phoneticFullName: "AY-da", phoneticGivenName: "AY-da" }],
  };
  for (const [input, entry] of [
    [
      {
        addresses: [
          { formatted: "Example Street 1, ring twice", postal_code: "12345" },
        ],
      },
      open("addresses", "street", ["formatted"]),
    ],
    [
      { name: { phonetic_full: "AY-da", phonetic_given: "OW" } },
      open("name", null, ["phonetic_full"], null),
    ],
    [
      { birthday: { day: 11, month: 12, text: "10 December" } },
      open("birthday", null, ["text"], null),
    ],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one change after the other.
    const failure = await refused(input, own);
    assert.deepEqual(failure.entries, [entry]);
    assert.match(failure.message, /changed or as null, not as it was/u);
  }
  assert.deepEqual(
    await changed(
      "birthdays",
      { birthday: { day: 11, month: 12, text: null } },
      own
    ),
    [{ date: { day: 11, month: 12 } }]
  );
});

test("two addresses under one text are each given back with it", async () => {
  const text = "Main St 1, A";
  const [one, two] = [
    inStreet("A", { formattedValue: text, postalCode: "1000" }),
    inStreet("A", { formattedValue: text, postalCode: "2000", type: "work" }),
  ];
  const after = await changed(
    "addresses",
    {
      addresses: [
        {
          city: "A",
          formatted: null,
          postal_code: "1001",
          street: "Main St 1",
          type: null,
        },
        {
          city: "A",
          formatted: text,
          postal_code: "2000",
          street: "Main St 1",
          type: "work",
        },
      ],
    },
    { ...ADA, addresses: [one, two] }
  );
  assert.deepEqual(after, [inStreet("A", { postalCode: "1001" }), two]);
});

test("a refusal names at once what its own answer may ask for next", async () => {
  const { entries } = await refused(
    { addresses: [{ formatted: "New Street 2, B" }] },
    {
      ...ADA,
      addresses: [
        {
          city: "A",
          country: "Exampleland",
          formattedValue: "Somewhere",
          type: "home",
        },
      ],
    }
  );
  assert.deepEqual(entries, [
    open("addresses", "formatted", ["city", "country", "type"]),
  ]);
});

test("an entry of a linked profile is no part of a change, and the refusal says to leave all of it out", async () => {
  const { run, sent } = book(ADA);
  const result = await run(
    call(untyped, {
      phones: [{ from_profile: true, value: "+1 555 0102" }],
      resource_name: "people/c7",
    })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof FieldNotTaken,
    JSON.stringify(result)
  );
  assert.match(result.failure.message, /leave that whole entry out/u);
  assert.deepEqual(sent, []);
});

test("the mark of the main one stays with one for one, and is asked for among several", async () => {
  const main = { metadata: { sourcePrimary: true } } as const;
  const one = { ...ADA, phoneNumbers: [{ ...ADA.phoneNumbers[0], ...main }] };
  assert.deepEqual(
    await changed(
      "phoneNumbers",
      { phones: [{ type: "mobile", value: "+1 555 0101" }] },
      one
    ),
    [{ type: "mobile", value: "+1 555 0101", ...main }]
  );
  const input = {
    emails: [
      { display_name: null, type: "work", value: "new@example.com" },
      { value: "al@example.org" },
    ],
  };
  const { entries, message } = await refused(input);
  assert.deepEqual(entries, [open("emails", "value", ["main"])]);
  assert.match(message, /main as true or false, not null/u);
});
