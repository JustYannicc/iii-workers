// Deleting many contacts at once: the person reads how many there are and is shown the whole call, and
// every one of them is compared with Google before the first is deleted.
import assert from "node:assert/strict";

import type { Sent } from "connect/testing";
import { NeedsPersonApproval } from "person-approval/contract";
import { test } from "vitest";

import {
  deletePeople,
  deletePerson,
  describeDeletePeople,
  describeDeletePerson,
  describeMergePeople,
  NotWhatWasApproved,
} from "../src/contracts.ts";
import {
  allowed,
  allowedUnseen,
  denied,
  lineOf,
  linesOf,
  runs,
  untyped,
} from "./approvals.ts";
import type { Route } from "./approvals.ts";

type Contact = (typeof deletePeople.input.Type)["contacts"][number];

const many = (count: number): Contact[] =>
  Array.from({ length: count }, (_, at) => ({
    known_by: `person${at}@example.com`,
    name: `Person ${String(at).padStart(3, "0")}`,
    resource_name: `people/c4210896753102938${at}`,
  }));

const personOf = ({ known_by, name, resource_name }: Contact) => ({
  ...(known_by !== null && {
    emailAddresses: [{ value: "other@example.com" }, { value: known_by }],
  }),
  ...(name !== null && { names: [{ displayName: name }] }),
  resourceName: resource_name,
});

/** The names a read asks for, as they stand in its path. */
const askedIn = ({ path }: Sent) =>
  new URL(path, "https://example.com").searchParams.getAll("resourceNames");

/** Google with these contacts, answering for the last name first. */
const google =
  (there: readonly Contact[]): Route =>
  (sent) => {
    if (sent.method !== "GET") {
      return {};
    }
    const responses = askedIn(sent).map((name) => {
      const found = there.find((each) => each.resource_name === name);
      return {
        requestedResourceName: name,
        ...(found === undefined
          ? { status: { code: 5 } }
          : { person: personOf(found), status: {} }),
      };
    });
    return { responses: responses.toReversed() };
  };

const NAMES = [
  "Ada Lovelace",
  "Alan Turing",
  "Barbara Liskov",
  "Edsger Dijkstra",
];
const forty = {
  account: "work",
  contacts: many(40).map((each, at) => ({
    ...each,
    name: NAMES[at] ?? each.name,
  })),
};

test("forty contacts are counted in the line, and go once the person was shown them all", async () => {
  assert.equal(
    await lineOf(describeDeletePeople, forty),
    '40 contacts. Delete them from your contacts. Google Contacts may keep them in its bin for 30 days, or they are gone FOR GOOD. More: open the whole call. Some of it: contacts "Ada Lovelace", "Alan Turing", "Barbara Liskov". As account "work"'
  );
  const { changes, failure, result } = await allowed(
    deletePeople,
    forty,
    google(forty.contacts)
  );
  assert.equal(failure, undefined);
  const names = forty.contacts.map((each) => each.resource_name);
  assert.deepEqual(
    changes.map(({ body, path }) => ({ body, path })),
    [
      {
        body: { resourceNames: names },
        path: "/v1/people:batchDeleteContacts",
      },
    ]
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.deleted, names);
});

test("without the whole call shown nothing is asked of Google, for one contact either, and the description says what deletes one", async () => {
  const [one] = many(1);
  assert.ok(one !== undefined);
  for (const input of [forty, { contacts: [one] }]) {
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const { failure, sent } = await allowedUnseen(
      deletePeople,
      input,
      google(input.contacts)
    );
    assert.ok(failure instanceof NeedsPersonApproval);
    assert.equal(failure.reason, "not_shown_in_full");
    assert.deepEqual(sent, []);
  }
  for (const { failure, sent } of [
    await denied(deletePeople, forty, google(forty.contacts)),
    await runs(deletePeople, forty, google(forty.contacts)),
  ]) {
    assert.ok(failure instanceof NeedsPersonApproval);
    assert.notEqual(failure.reason, "not_shown_in_full");
    assert.deepEqual(sent, []);
  }
  assert.match(
    deletePeople.description,
    /google-contacts::people::delete deletes one contact without that\./u
  );
  const alone = await allowedUnseen(
    deletePerson,
    { name: one.name, resource_name: one.resource_name },
    () => personOf(one)
  );
  assert.equal(alone.failure, undefined);
});

test("a few stand whole in the line, each with what tells it from another of its name", async () => {
  const [first, second, third] = ["people/c1", "people/c2", "people/c3"];
  const BIN =
    "Google Contacts may keep them in its bin for 30 days, or they are gone FOR GOOD. As default account";
  assert.deepEqual(
    await linesOf(describeDeletePeople, [
      {
        contacts: [
          { known_by: "ada@example.com", name: "Ada", resource_name: first },
          { known_by: "+44 7700 900123", name: "Ada", resource_name: second },
          { known_by: null, name: "Ada", resource_name: third },
        ],
      },
      {
        contacts: [
          { known_by: "Engines Ltd", name: null, resource_name: first },
          { known_by: null, name: null, resource_name: second },
        ],
      },
      {
        contacts: [
          { known_by: "ada@example.com", name: "Ada", resource_name: first },
        ],
      },
    ]),
    [
      `Delete 3 contacts: "Ada" ("ada@example.com"), "Ada" ("+44 7700 900123"), "Ada" ("people/c3"). ${BIN}`,
      `Delete 2 contacts: WITHOUT A NAME, "Engines Ltd", WITHOUT NAME, EMAIL, PHONE OR COMPANY ("people/c2"). ${BIN}`,
      `Delete the contact "Ada" ("ada@example.com"). ${BIN.replace("keep them", "keep it").replace("they are", "it is")}`,
    ]
  );
});

test("however long the names, the line says how many go and that it may be for good", async () => {
  const calls = Array.from({ length: 300 }, (_, letters) => ({
    account: "a".repeat((letters % 30) + 1),
    contacts: many((letters % 4) + 1).map((each, at) => ({
      ...each,
      name: `${"n".repeat(letters + 1)}${at}`,
    })),
  }));
  const lines = await linesOf(describeDeletePeople, calls);
  assert.ok(lines.some((line) => line.includes(": open the whole call.")));
  assert.ok(lines.some((line) => !line.includes(": open the whole call.")));
  for (const [at, line] of lines.entries()) {
    const count = calls[at]?.contacts.length ?? 0;
    assert.ok(line.length <= 256, line);
    assert.match(line, /gone FOR GOOD\./u);
    assert.ok(
      line.includes(count === 1 ? "contact" : `${count} contacts`),
      line
    );
    assert.ok(line.endsWith(`As account "${calls[at]?.account}"`), line);
  }
});

test("five hundred are read two hundred at a time, all of them before the one deletion", async () => {
  const contacts = many(500);
  const { failure, sent } = await allowed(
    deletePeople,
    { contacts },
    google(contacts)
  );
  assert.equal(failure, undefined);
  assert.deepEqual(
    sent.map((each) => [each.method, askedIn(each).length]),
    [
      ["GET", 200],
      ["GET", 200],
      ["GET", 100],
      ["POST", 0],
    ]
  );
  assert.deepEqual(
    sent.flatMap(askedIn),
    contacts.map((each) => each.resource_name)
  );
  // The last one is another by now: none of the others goes.
  const last = await allowed(
    deletePeople,
    { contacts },
    google([
      ...contacts.slice(0, -1),
      ...contacts.slice(-1).map((each) => ({ ...each, name: "Eve" })),
    ])
  );
  assert.ok(last.failure instanceof NotWhatWasApproved);
  assert.deepEqual(last.failure.resource_names, [
    contacts.at(-1)?.resource_name,
  ]);
  assert.deepEqual(last.changes, []);
});

const ada: Contact = {
  known_by: "ada@example.com",
  name: "Ada",
  resource_name: "people/c1",
};
const bo: Contact = { known_by: null, name: null, resource_name: "people/c2" };
const both = google([ada, bo]);
test.each<readonly [string, readonly Contact[], Route, readonly string[]]>([
  ["another name", [{ ...ada, name: "ada" }, bo], both, ["people/c1"]],
  ["a name left out", [{ ...ada, name: null }, bo], both, ["people/c1"]],
  ["a name it has not", [ada, { ...bo, name: "Bo" }], both, ["people/c2"]],
  [
    "another address",
    [{ ...ada, known_by: "a@example.com" }, bo],
    both,
    ["people/c1"],
  ],
  [
    "an address left out",
    [{ ...ada, known_by: null }, bo],
    both,
    ["people/c1"],
  ],
  [
    "each called as the other",
    [
      { ...ada, resource_name: "people/c2" },
      { ...bo, resource_name: "people/c1" },
    ],
    both,
    ["people/c2", "people/c1"],
  ],
  ["one that is gone", [ada, bo], google([ada]), ["people/c2"]],
  ["none that Google gives", [ada, bo], () => ({}), ["people/c1", "people/c2"]],
  [
    "one Google gives beside an error",
    [ada],
    () => ({
      responses: [
        {
          person: personOf(ada),
          requestedResourceName: "people/c1",
          status: { code: 13 },
        },
      ],
    }),
    ["people/c1"],
  ],
  [
    "one that answers under another resource name",
    [ada],
    () => ({
      responses: [
        {
          person: { ...personOf(ada), resourceName: "people/c9" },
          requestedResourceName: "people/c1",
        },
      ],
    }),
    ["people/c1"],
  ],
  [
    "one that Google answers twice, once as the person read it",
    [ada],
    () => ({
      responses: [ada, { ...ada, name: "Eve" }].map((each) => ({
        person: personOf(each),
        requestedResourceName: "people/c1",
      })),
    }),
    ["people/c1"],
  ],
  [
    "one known by a company beside its address",
    [{ ...ada, known_by: "Engines Ltd" }],
    () => ({
      responses: [
        {
          person: {
            ...personOf(ada),
            organizations: [{ name: "Engines Ltd" }],
          },
          requestedResourceName: "people/c1",
        },
      ],
    }),
    ["people/c1"],
  ],
  [
    "one Google does not say it was asked for",
    [ada],
    () => ({ responses: [{ person: personOf(ada) }] }),
    ["people/c1"],
  ],
])(
  "nothing is deleted when one of them is otherwise: %s",
  async (_, contacts, route, others) => {
    const { changes, failure } = await allowed(
      deletePeople,
      { contacts },
      route
    );
    assert.ok(failure instanceof NotWhatWasApproved, String(failure));
    assert.deepEqual(failure.resource_names, others);
    assert.doesNotMatch(failure.message, /Ada|example\.com/u);
    assert.deepEqual(changes, []);
  }
);

test("a refusal names a few of the contacts that are otherwise, and holds them all", async () => {
  const { failure } = await allowed(deletePeople, forty, google([]));
  assert.ok(failure instanceof NotWhatWasApproved);
  assert.equal(failure.resource_names?.length, 40);
  assert.match(
    failure.message,
    /^Nothing was changed: .* \((?:people\/c\d+, ){4}people\/c\d+ and 35 more, all in resource_names\)\. /u
  );
});

/** Google with one Ada of Engines Ltd, and these numbers of hers. */
const atEngines =
  (...numbers: readonly string[]): Route =>
  () => ({
    responses: [
      {
        person: {
          names: [{ displayName: "Ada" }],
          organizations: [{ name: "Engines Ltd" }],
          phoneNumbers: numbers.map((value) => ({ value })),
          resourceName: "people/c1",
        },
        requestedResourceName: "people/c1",
      },
    ],
  });
test("a company tells who a contact is only where it has no address and no number", async () => {
  const input = { contacts: [{ ...ada, known_by: "Engines Ltd" }] };
  const alone = await allowed(deletePeople, input, atEngines());
  assert.equal(alone.failure, undefined);
  assert.equal(alone.changes.length, 1);
  const beside = await allowed(
    deletePeople,
    input,
    atEngines("+44 7700 900123")
  );
  assert.ok(beside.failure instanceof NotWhatWasApproved);
  assert.deepEqual(beside.changes, []);
});

test("a refused read deletes nothing", async () => {
  const { changes, failure } = await allowed(deletePeople, forty, () => {});
  assert.equal(failure?._tag, "ServiceRefused");
  assert.deepEqual(changes, []);
});

test("none, too many and one twice are refused, and the person reads why", async () => {
  for (const [contacts, why] of [
    [[], /names no contact/u],
    [many(501), /more than 500 contacts/u],
    [[ada, bo, ada], /names a contact twice/u],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const line = await lineOf(describeDeletePeople, { contacts });
    assert.match(line, /^This will be refused: /u);
    assert.match(line, why);
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const { failure, sent } = await runs(deletePeople, { contacts }, both);
    assert.equal(failure?._tag, "CallFailed");
    assert.match(failure.message, why);
    assert.deepEqual(sent, []);
  }
});

test("a field it does not take is refused by its place, and the person reads so", async () => {
  const given = { contacts: [{ ...ada, email: "ada@example.com" }] };
  const { result } = await runs(
    untyped(describeDeletePeople),
    { arguments: given },
    both
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    refused: "it takes no field contacts[0].email",
    summary: `This will be refused: it takes no field "contacts[0].email"`,
  });
  const { failure, sent } = await runs(untyped(deletePeople), given, both);
  assert.equal(failure?._tag, "CallFailed");
  assert.match(failure.message, /takes no field contacts\[0\]\.email/u);
  assert.deepEqual(sent, []);
});

test("the mail address a contact is known by is said with what is odd about it, a company as it is", async () => {
  const ODD = "bo@ex\u0430mple.com";
  const known = { known_by: ODD };
  const [several = "", company = ""] = await linesOf(describeDeletePeople, [
    {
      contacts: [
        { known_by: ODD, name: "Bo", resource_name: "people/c1" },
        { known_by: ODD, name: null, resource_name: "people/c2" },
      ],
    },
    {
      contacts: [
        { known_by: "M\u00FCller", name: null, resource_name: "people/c1" },
      ],
    },
  ]);
  assert.match(
    several,
    /"Bo" \("bo@ex\u0430mple\.com" \(CYRILLIC \u0430\)\), WITHOUT A NAME, "bo@ex\u0430mple\.com" \(CYRILLIC \u0430\)/u
  );
  assert.match(company, /WITHOUT A NAME, "M\u00FCller"\./u);
  const merged = await lineOf(describeMergePeople, {
    names: [known, known],
    resource_names: ["people/c1", "people/c2"],
  });
  assert.match(
    merged,
    /^Merge into .*WITHOUT A NAME, "bo@ex\u0430mple\.com" \(CYRILLIC \u0430\) \(people\/c1\).*DELETE WITHOUT A NAME, "bo@ex\u0430mple\.com" \(CYRILLIC \u0430\) \(people\/c2\)/u
  );
  assert.match(
    await lineOf(describeDeletePerson, {
      name: known,
      resource_name: "people/c1",
    }),
    /WITHOUT A NAME, "bo@ex\u0430mple\.com" \(CYRILLIC \u0430\) \(people\/c1\)/u
  );
});
