// Merge & fix, and the functions for what Google's API does not offer yet.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Effect, Predicate } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  emptyTrash,
  findDuplicates,
  listTrash,
  mergePeople,
  NotOffered,
  undoChanges,
  updateSettings,
} from "../src/contracts.ts";
import { DETAIL_FIELDS } from "../src/person.ts";
import { asking, once } from "./gate.ts";
import { functions } from "./support.ts";

const person = (
  id: string,
  name: string,
  more: Record<string, unknown> = {}
) => ({
  names: [{ displayName: name }],
  resourceName: `people/c${id}`,
  ...more,
});

test("duplicates are contacts sharing an email, a phone number or a name, across pages", async () => {
  const { run, sent } = withConnect(functions(), (asked) =>
    asked.query?.pageToken === undefined
      ? {
          body: {
            connections: [
              person("1", "Ada Lovelace", {
                emailAddresses: [{ value: "ada@example.com" }],
                phoneNumbers: [{ value: "+44 7700 900123" }],
              }),
              person("2", "A. Lovelace", {
                emailAddresses: [{ value: "ADA@example.com " }],
              }),
            ],
            nextPageToken: "p2",
          },
          status: 200,
        }
      : {
          body: {
            connections: [
              person("3", "Countess", {
                phoneNumbers: [{ value: "07700 900123" }],
              }),
              {
                emailAddresses: [{ value: "ada@example.com" }],
                resourceName: "people/c5",
              },
              person("4", "Alan Turing", {
                phoneNumbers: [
                  { type: "home", value: "+1 555 0100 77" },
                  { type: "work", value: "+1 555 0100 77" },
                ],
              }),
            ],
          },
          status: 200,
        }
  );
  const result = await run(call(findDuplicates, {}));
  assert.deepEqual(
    sent.map((each) => each.query),
    [
      {
        pageSize: "1000",
        personFields: "names,emailAddresses,phoneNumbers,organizations",
      },
      {
        pageSize: "1000",
        pageToken: "p2",
        personFields: "names,emailAddresses,phoneNumbers,organizations",
      },
    ]
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    complete: true,
    groups: [
      {
        matches: [
          { a: "people/c1", b: "people/c2", because: ["email"] },
          { a: "people/c1", b: "people/c5", because: ["email"] },
          { a: "people/c2", b: "people/c5", because: ["email"] },
          { a: "people/c1", b: "people/c3", because: ["phone"] },
        ],
        // As google-contacts::people::merge takes them.
        names: [
          "Ada Lovelace",
          "A. Lovelace",
          "Countess",
          { known_by: "ada@example.com" },
        ],
        resource_names: ["people/c1", "people/c2", "people/c3", "people/c5"],
      },
    ],
    ignored_keys: 0,
    read: 5,
  });
});

test("a merge reads each contact, combines them into the first without repeats, then deletes the rest", async () => {
  const ada = person("1", "Ada Lovelace", {
    biographies: [{ value: "Met at the demo." }],
    emailAddresses: [
      {
        metadata: { primary: true, sourcePrimary: true },
        value: "ada@example.com",
      },
    ],
    memberships: [
      {
        contactGroupMembership: {
          contactGroupResourceName: "contactGroups/myContacts",
        },
      },
    ],
    metadata: { sources: [{ etag: "e1", id: "1", type: "CONTACT" }] },
  });
  const contacts: Record<string, unknown> = {
    "/v1/people/c1": ada,
    "/v1/people/c2": person("2", "A. Lovelace", {
      biographies: [{ value: "Likes engines." }],
      emailAddresses: [
        { value: "Ada@Example.com" },
        { metadata: { sourcePrimary: true }, value: "countess@example.com" },
      ],
      memberships: [
        {
          contactGroupMembership: {
            contactGroupResourceName: "contactGroups/f1",
          },
        },
      ],
      phoneNumbers: [{ type: "mobile", value: "+1 555 0100" }],
    }),
  };
  const { run, sent } = asking((asked: Sent): Answer =>
    asked.method === "GET"
      ? { body: contacts[asked.path], status: 200 }
      : {
          body: asked.method === "PATCH" ? person("1", "Ada Lovelace") : {},
          status: 200,
        }
  );
  const result = await run(
    once(mergePeople, {
      names: ["Ada Lovelace", "A. Lovelace"],
      resource_names: ["people/c1", "people/c2"],
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    sent.map((each) => `${each.method} ${each.path}`).toSorted(),
    [
      // What each is called, then all of it.
      "GET /v1/people/c1",
      "GET /v1/people/c1",
      "GET /v1/people/c2",
      "GET /v1/people/c2",
      "PATCH /v1/people/c1:updateContact",
      "POST /v1/people:batchDeleteContacts",
    ]
  );
  assert.equal(sent[2]?.query?.sources, "READ_SOURCE_TYPE_CONTACT");
  const update = sent.find((each) => each.method === "PATCH");
  assert.deepEqual(update?.query, {
    personFields: DETAIL_FIELDS,
    updatePersonFields:
      "biographies,emailAddresses,memberships,names,phoneNumbers",
  });
  assert.deepEqual(update?.body, {
    ...ada,
    biographies: [
      {
        contentType: "TEXT_PLAIN",
        value: "Met at the demo.\n\nLikes engines.",
      },
    ],
    emailAddresses: [
      // The kept contact's main one stays it, and no other becomes a second.
      { metadata: { sourcePrimary: true }, value: "ada@example.com" },
      { value: "countess@example.com" },
    ],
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
    names: [{ displayName: "Ada Lovelace" }],
    phoneNumbers: [{ type: "mobile", value: "+1 555 0100" }],
  });
  // The rest are deleted only after the kept contact holds everything.
  assert.equal(sent.at(-1)?.path, "/v1/people:batchDeleteContacts");
  assert.deepEqual(sent.at(-1)?.body, { resourceNames: ["people/c2"] });
  assert.deepEqual(result.success.deleted, ["people/c2"]);
});

test("a merge names at least two different contacts", async () => {
  const { run, sent } = withConnect(functions(), { body: {}, status: 200 });
  const results = await Promise.all([
    run(call(mergePeople, { names: [null], resource_names: ["people/c1"] })),
    run(
      call(mergePeople, {
        names: [null, null],
        resource_names: ["people/c1", "people/c1"],
      })
    ),
  ]);
  assert.deepEqual(
    results.map((each) => each._tag),
    ["Failure", "Failure"]
  );
  assert.equal(sent.length, 0);
});

test("what Google's API does not offer fails with NotOffered naming the route, and asks Google nothing", async () => {
  const { run, sent } = withConnect(functions(), { body: {}, status: 200 });
  const results = await run(
    Effect.all([
      Effect.flip(call(listTrash, {})),
      Effect.flip(call(emptyTrash, {})),
      Effect.flip(call(undoChanges, { to: "2026-12-01T00:00:00Z" })),
      Effect.flip(call(updateSettings, { sort_by: "last_name" })),
    ])
  );
  assert.ok(results._tag === "Success");
  for (const failure of results.success) {
    assert.ok(failure instanceof NotOffered);
    assert.match(
      failure.message,
      /does not offer .+; planned route: iii's browser worker on contacts\.google\.com/u
    );
  }
  assert.equal(sent.length, 0);
});

test("a key many contacts share, such as a switchboard, joins nobody", async () => {
  const switchboard = { phoneNumbers: [{ value: "+1 555 0100 00" }] };
  const { run } = withConnect(functions(), {
    body: {
      connections: Array.from({ length: 6 }, (_, index) =>
        person(String(index + 1), `Colleague ${index + 1}`, switchboard)
      ),
    },
    status: 200,
  });
  const result = await run(call(findDuplicates, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.groups, []);
  assert.equal(result.success.ignored_keys, 1);
});

test("a merge counts one number written two ways once, and notes merged before only once", async () => {
  const contacts: Record<string, unknown> = {
    "/v1/people/c1": person("1", "Ada", {
      biographies: [{ contentType: "TEXT_PLAIN", value: "First.\n\nSecond." }],
      phoneNumbers: [
        { canonicalForm: "+447700900123", value: "+44 7700 900123" },
      ],
    }),
    "/v1/people/c2": person("2", "Ada", {
      biographies: [{ contentType: "TEXT_PLAIN", value: "Second." }],
      phoneNumbers: [{ canonicalForm: "+447700900123", value: "07700 900123" }],
    }),
  };
  const { run, sent } = asking((asked: Sent): Answer =>
    asked.method === "GET"
      ? { body: contacts[asked.path], status: 200 }
      : {
          body: asked.method === "PATCH" ? person("1", "Ada") : {},
          status: 200,
        }
  );
  await run(
    once(mergePeople, {
      names: ["Ada", "Ada"],
      resource_names: ["people/c1", "people/c2"],
    })
  );
  const update = sent.find((each) => each.method === "PATCH");
  const body = update?.body;
  assert.ok(Predicate.hasProperty(body, "phoneNumbers"));
  assert.ok(Predicate.hasProperty(body, "biographies"));
  assert.deepEqual(body.biographies, [
    { contentType: "TEXT_PLAIN", value: "First.\n\nSecond." },
  ]);
  assert.deepEqual(body.phoneNumbers, [
    { canonicalForm: "+447700900123", value: "+44 7700 900123" },
  ]);
  // Every field a change can write is read, so deleting the other contact loses none of them.
  const read = String(sent[2]?.query?.personFields).split(",");
  for (const kept of [
    "externalIds",
    "genders",
    "occupations",
    "locations",
    "metadata",
  ]) {
    assert.ok(read.includes(kept), kept);
  }
});
