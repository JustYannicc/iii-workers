// What a merge keeps and loses, field by field: all of the first contact stays, everything of the
// others it does not have comes in, and what is lost is what the line the person approves says.
import assert from "node:assert/strict";

import type { Answer, Sent } from "connect/testing";
import type { Schema } from "effect";
import { test } from "vitest";

import { combine, MERGE_FIELDS } from "../src/combine.ts";
import { MergedNotDeleted, mergePeople } from "../src/contracts.ts";
import { asking, once } from "./gate.ts";

type Contact = Parameters<typeof combine>[0];
type Json = typeof Schema.Json.Type;
type Pairs = Readonly<Record<string, readonly [Json, Json]>>;

/** Two entries of every list that say something else, by one letter or one part. */
const LISTS = {
  addresses: [
    { formattedValue: "Main St 1, Bern", type: "home" },
    { formattedValue: "Elm St 2, Lyon", type: "home" },
  ],
  calendarUrls: [
    { url: "https://example.com/a" },
    { url: "https://example.com/A" },
  ],
  clientData: [
    { key: "a", value: "x" },
    { key: "a", value: "X" },
  ],
  emailAddresses: [
    { type: "home", value: "ada@example.com" },
    { type: "work", value: "ada@example.com" },
  ],
  events: [
    { date: { day: 1, month: 2, year: 2020 }, type: "anniversary" },
    { date: { day: 1, month: 2 }, type: "other" },
  ],
  externalIds: [{ value: "a1" }, { value: "A1" }],
  imClients: [
    { protocol: "skype", username: "ada" },
    { protocol: "aim", username: "ada" },
  ],
  interests: [{ value: "engines" }, { value: "Engines" }],
  locales: [{ value: "en" }, { value: "de" }],
  locations: [
    { floor: "1", value: "Bern" },
    { floor: "2", value: "Bern" },
  ],
  memberships: [
    { contactGroupMembership: { contactGroupResourceName: "contactGroups/a" } },
    { contactGroupMembership: { contactGroupResourceName: "contactGroups/b" } },
  ],
  miscKeywords: [
    { type: "HOME", value: "x" },
    { type: "WORK", value: "x" },
  ],
  nicknames: [{ value: "ada" }, { value: "ADA" }],
  occupations: [{ value: "poet" }, { value: "engineer" }],
  organizations: [
    { current: false, name: "Engines Ltd" },
    { current: true, name: "Engines Ltd" },
  ],
  phoneNumbers: [
    { canonicalForm: "+447700900123", type: "home", value: "07700 900123" },
    { canonicalForm: "+447700900123", type: "mobile", value: "07700 900123" },
  ],
  relations: [
    { person: "Bo", type: "friend" },
    { person: "Bo", type: "manager" },
  ],
  sipAddresses: [
    { value: "sip:a@example.com" },
    { value: "sip:A@example.com" },
  ],
  urls: [{ value: "https://youtu.be/AbC" }, { value: "https://youtu.be/aBc" }],
  userDefined: [
    { key: "Shoe", value: "40" },
    { key: "shoe", value: "40" },
  ],
} satisfies Pairs;
const SINGLES = {
  birthdays: [
    { date: { day: 10, month: 12, year: 1815 } },
    { date: { day: 1, month: 1, year: 1816 } },
  ],
  genders: [
    { addressMeAs: "she/her", value: "female" },
    { value: "unspecified" },
  ],
  names: [{ givenName: "Ada" }, { givenName: "Augusta" }],
} satisfies Pairs;

test("every field a change can write is gone through below", () => {
  assert.deepEqual(
    MERGE_FIELDS.split(",").toSorted(),
    [
      ...Object.keys(LISTS),
      ...Object.keys(SINGLES),
      "biographies",
      "metadata",
    ].toSorted()
  );
});

test.each(Object.entries(LISTS))(
  "%s: an entry that says anything else stays, one that says no more is there once",
  (field, [one, other]) => {
    // Whoever has it, and in whichever order, the first contact's own two included.
    for (const [a, b] of [
      [one, other],
      [other, one],
    ] as const) {
      assert.deepEqual(combine({ [field]: [a] }, [{ [field]: [b] }]), {
        [field]: [a, b],
      });
      assert.deepEqual(combine({ [field]: [a, b] }, [{ [field]: [b, a] }]), {
        [field]: [a, b],
      });
      assert.deepEqual(combine({}, [{ [field]: [a] }, { [field]: [b, a] }]), {
        [field]: [a, b],
      });
    }
  }
);

test.each(Object.entries(SINGLES))(
  "%s: the first contact's stays whole, and another's comes in where it has none",
  (field, [one, other]) => {
    assert.deepEqual(combine({ [field]: [one] }, [{ [field]: [other] }]), {
      [field]: [one],
    });
    for (const none of [{}, { [field]: [] }, { [field]: [{ metadata: {} }] }]) {
      assert.deepEqual(
        combine(none, [none, { [field]: [other] }, { [field]: [one] }]),
        { [field]: [other] }
      );
    }
  }
);

const lists = (field: string, kept: readonly Json[], theirs: readonly Json[]) =>
  combine({ [field]: kept }, [{ [field]: theirs }])[field];

test("what says no more than an entry there goes: other capitals of an address, a number written otherwise, a part less", () => {
  for (const [field, kept, theirs] of [
    [
      "emailAddresses",
      { type: "home", value: "ada@example.com" },
      { formattedType: "Home", value: " Ada@Example.com" },
    ],
    [
      "phoneNumbers",
      {
        canonicalForm: "+447700900123",
        type: "home",
        value: "+44 7700 900123",
      },
      { canonicalForm: "+447700900123", value: "(07700) 900-123" },
    ],
    [
      "addresses",
      { city: "Bern", formattedValue: "Main St 1\nBern", type: "home" },
      { city: "Bern", type: "home" },
    ],
    [
      "organizations",
      { endDate: { year: 2020 }, name: "Engines Ltd", title: "Boss" },
      { endDate: { year: 2020 }, name: "Engines Ltd" },
    ],
  ] as const) {
    assert.deepEqual(lists(field, [kept], [theirs]), [kept], field);
  }
});

test("a number with more beside it stays, though Google counts it as the same", () => {
  const kept = { canonicalForm: "+41441234567", value: "044 123 45 67" };
  for (const value of ["044 123 45 67 ext. 5", "044 123 45 67 (after 6)"]) {
    const theirs = { canonicalForm: "+41441234567", value };
    assert.deepEqual(lists("phoneNumbers", [kept], [theirs]), [kept, theirs]);
  }
});

test("the first contact's main entry stays the main one, wherever it stands", () => {
  const main = { metadata: { primary: true, sourcePrimary: true } };
  assert.deepEqual(
    lists(
      "emailAddresses",
      [{ value: "a@example.com" }, { ...main, value: "b@example.com" }],
      [{ ...main, value: "c@example.com" }]
    ),
    [
      { value: "a@example.com" },
      { metadata: { sourcePrimary: true }, value: "b@example.com" },
      { value: "c@example.com" },
    ]
  );
});

const note = (value: string, contentType = "TEXT_PLAIN"): Contact => ({
  biographies: [{ contentType, value }],
});

test("the first contact's note stays as it is, and every paragraph of the others' it does not have comes below", () => {
  assert.deepEqual(
    combine(note("  One.\n\n\nTwo.\n\nOne."), [
      note("Two.\n\nThree."),
      note("Three.\n\nFour."),
    ]),
    note("  One.\n\n\nTwo.\n\nOne.\n\nThree.\n\nFour.")
  );
  // Merged again after a deletion that failed, nothing repeats, in HTML neither.
  const html = combine(note("<b>One</b>", "TEXT_HTML"), [
    note("Two", "TEXT_HTML"),
  ]);
  assert.deepEqual(html, note("<b>One</b><br><br>Two", "TEXT_HTML"));
  assert.deepEqual(combine(html, [note("Two", "TEXT_HTML")]), html);
});

test("a merge whose deletion fails says that the first contact is changed already", async () => {
  const { run, sent } = asking(({ method, path }: Sent): Answer => {
    if (path.endsWith(":batchDeleteContacts")) {
      return {
        body: { error: { code: 404, message: "Ada is gone" } },
        status: 404,
      };
    }
    const id = method === "PATCH" ? "c1" : (path.split("/").at(-1) ?? "");
    return {
      body: {
        metadata: { sources: [{ etag: "e1", type: "CONTACT" }] },
        names: [{ displayName: "Ada" }],
        resourceName: `people/${id}`,
      },
      status: 200,
    };
  });
  const result = await run(
    once(mergePeople, {
      names: ["Ada", "Ada"],
      resource_names: ["people/c1", "people/c2"],
    })
  );
  assert.ok(result._tag === "Failure");
  const { failure } = result;
  assert.ok(failure instanceof MergedNotDeleted, String(failure));
  assert.equal(failure.merged, "people/c1");
  assert.deepEqual(failure.not_deleted, ["people/c2"]);
  assert.match(failure.message, /^people\/c1 is changed already/u);
  assert.doesNotMatch(failure.message, /Ada/u);
  assert.equal(sent.filter(({ method }) => method === "PATCH").length, 1);
});
