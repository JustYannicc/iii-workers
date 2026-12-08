// The functions on a test worker with a stand-in for connect: what they ask connect to send, and
// what they make of Google's answers. No engine, no connect, no Google.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { call, implement, serve, testLayer, waitFor } from "iii-effect";
import { listAccounts, request } from "signalbox-connect/contracts";
import type { Account } from "signalbox-connect/contracts";
import { withConnect } from "signalbox-connect/testing";
import type { Answer, Sent } from "signalbox-connect/testing";

import {
  getPerson,
  listPeople,
  searchPeople,
  ServiceRefused,
} from "../src/contracts.ts";
import {
  getPersonLive,
  listPeopleLive,
  searchPeopleLive,
} from "../src/people.ts";
import { WarmedUp } from "../src/warm-up.ts";

const account = (name: string, services: string[]): Account => ({
  account: name,
  connected_at: "2026-12-01T00:00:00.000Z",
  default: name === "personal",
  identity: { id: name, name: `${name}@example.com` },
  labels: [],
  scopes: [],
  service: "google",
  services,
  sign_in_url: `https://engine.example.com/connect/start?account=${name}`,
  status: "connected",
});

/** The functions with a fresh warm-up memory, and connect's account list as connect answers it. */
const functions = (accounts: Account[] = []) =>
  serve(
    searchPeopleLive,
    getPersonLive,
    listPeopleLive,
    implement(listAccounts, (given) =>
      Effect.succeed({
        accounts: accounts.filter(
          (each) =>
            given.service === undefined || each.service === given.service
        ),
      })
    )
  ).pipe(Layer.provide(WarmedUp.layer));

const ada = {
  emailAddresses: [
    { metadata: { primary: false }, type: "home", value: "ada@example.com" },
    {
      metadata: { primary: true },
      type: "work",
      value: "ada.lovelace@example.com",
    },
  ],
  etag: "%EgUBAi43PRoEAQIFByIMR0xCc0FMcVBJZEU9",
  names: [
    {
      displayName: "Ada Lovelace",
      familyName: "Lovelace",
      givenName: "Ada",
      metadata: { primary: true, source: { id: "1", type: "CONTACT" } },
    },
  ],
  organizations: [{ name: "Analytical Engines", title: "Programmer" }],
  phoneNumbers: [{ type: "mobile", value: "+41 79 000 00 00" }],
  photos: [{ default: true, url: "https://lh3.googleusercontent.com/default" }],
  resourceName: "people/c111",
};
const charles = {
  emailAddresses: [{ value: "charles@example.com" }],
  names: [{ displayName: "Charles Babbage" }],
  resourceName: "otherContacts/c222",
};

/** Google as it answers both searches: saved contacts find Ada, other contacts find Charles. */
const google = (sent: Sent): Answer => {
  if (sent.query?.query === "") {
    return { body: {}, status: 200 };
  }
  if (sent.path === "/v1/people:searchContacts") {
    return { body: { results: [{ person: ada }] }, status: 200 };
  }
  if (sent.path === "/v1/otherContacts:search") {
    return { body: { results: [{ person: charles }] }, status: 200 };
  }
  return { body: { error: { code: 404, message: "Not found" } }, status: 404 };
};

await test("a search warms up each source once, then asks both with the fields each allows", async () => {
  const { run, sent } = withConnect(functions(), google);
  // One run is one worker: the warm-up memory lasts across both searches.
  const both = await run(
    Effect.all([
      call(searchPeople, { account: "work", limit: 5, query: "ada" }),
      call(searchPeople, { account: "work", query: "char" }),
    ])
  );
  assert.ok(both._tag === "Success");
  const [first] = both.success;
  const warmUps = sent.filter((each) => each.query?.query === "");
  assert.deepEqual(
    warmUps
      .map((each) => ({ path: each.path, query: each.query }))
      .toSorted((a, b) => a.path.localeCompare(b.path)),
    [
      {
        path: "/v1/otherContacts:search",
        query: { query: "", readMask: "names,emailAddresses,phoneNumbers" },
      },
      {
        path: "/v1/people:searchContacts",
        query: {
          query: "",
          readMask: "names,emailAddresses,phoneNumbers,organizations,photos",
        },
      },
    ]
  );
  const searches = sent.filter((each) => each.query?.query === "ada");
  assert.deepEqual(
    searches
      .map((each) => ({
        account: each.account,
        method: each.method,
        pageSize: each.query?.pageSize,
        path: each.path,
        service: each.service,
      }))
      .toSorted((a, b) => a.path.localeCompare(b.path)),
    [
      {
        account: "work",
        method: "GET",
        pageSize: "5",
        path: "/v1/otherContacts:search",
        service: "google-contacts",
      },
      {
        account: "work",
        method: "GET",
        pageSize: "5",
        path: "/v1/people:searchContacts",
        service: "google-contacts",
      },
    ]
  );
  assert.equal(sent.length, 6, "two warm-ups and two searches of two each");
  assert.deepEqual(
    first.people.toSorted((a, b) => a.source.localeCompare(b.source)),
    [
      {
        account: "work",
        emails: [
          { type: "work", value: "ada.lovelace@example.com" },
          { type: "home", value: "ada@example.com" },
        ],
        name: "Ada Lovelace",
        organizations: [{ name: "Analytical Engines", title: "Programmer" }],
        phones: [{ type: "mobile", value: "+41 79 000 00 00" }],
        photo_url: null,
        resource_name: "people/c111",
        source: "contacts",
      },
      {
        account: "work",
        emails: [{ type: null, value: "charles@example.com" }],
        name: "Charles Babbage",
        organizations: [],
        phones: [],
        photo_url: null,
        resource_name: "otherContacts/c222",
        source: "other_contacts",
      },
    ]
  );
  assert.deepEqual(first.missed, []);
});

await test("two searches that start together send one warm-up per source between them", async () => {
  const { run, sent } = withConnect(functions(), google);
  const both = await run(
    Effect.all(
      [
        call(searchPeople, { account: "work", query: "ada" }),
        call(searchPeople, { account: "work", query: "ada" }),
      ],
      { concurrency: 2 }
    )
  );
  assert.ok(both._tag === "Success");
  assert.equal(sent.filter((each) => each.query?.query === "").length, 2);
  assert.deepEqual(
    both.success.map((each) => each.people.length),
    [2, 2]
  );
});

await test("with no account named, every Google account with Contacts on is searched, each warmed up on its own", async () => {
  const { run, sent } = withConnect(
    functions([
      account("personal", ["google-contacts", "gmail"]),
      account("work", ["google-contacts"]),
      account("mail-only", ["gmail"]),
    ]),
    google
  );
  const result = await run(call(searchPeople, { query: "ada" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.people
      .map((each) => `${each.account} ${each.source}`)
      .toSorted(),
    [
      "personal contacts",
      "personal other_contacts",
      "work contacts",
      "work other_contacts",
    ]
  );
  assert.deepEqual(
    sent
      .filter((each) => each.query?.query === "")
      .map((each) => `${each.account} ${each.path}`)
      .toSorted(),
    [
      "personal /v1/otherContacts:search",
      "personal /v1/people:searchContacts",
      "work /v1/otherContacts:search",
      "work /v1/people:searchContacts",
    ]
  );
  assert.ok(!sent.some((each) => each.account === "mail-only"));
});

await test("an account Google refuses is missed, and the others still answer", async () => {
  const { run, sent } = withConnect(
    functions([
      account("personal", ["google-contacts"]),
      account("work", ["google-contacts"]),
    ]),
    (asked) =>
      asked.account === "work"
        ? {
            body: {
              error: {
                code: 403,
                message: "Request had insufficient authentication scopes.",
              },
            },
            status: 403,
          }
        : google(asked)
  );
  const both = await run(
    Effect.all([
      call(searchPeople, { query: "ada" }),
      call(searchPeople, { query: "ada" }),
    ])
  );
  assert.ok(both._tag === "Success");
  const [result] = both.success;
  assert.deepEqual(
    [...new Set(result.people.map((each) => each.account))],
    ["personal"]
  );
  assert.equal(result.missed[0]?.account, "work");
  assert.match(result.missed[0]?.reason ?? "", /insufficient/u);
  // A failed warm-up is not remembered: the second search warms work up again, not personal.
  const warmUps = (name: string) =>
    sent.filter((each) => each.account === name && each.query?.query === "")
      .length;
  assert.equal(warmUps("personal"), 2);
  assert.equal(warmUps("work"), 4);
});

await test("an empty query is refused before anything is sent", async () => {
  const { run, sent } = withConnect(functions(), google);
  const result = await run(call(searchPeople, { query: "" }));
  assert.ok(result._tag === "Failure");
  assert.deepEqual(sent, []);
});

await test("reading a contact asks for its details and shapes addresses, birthdays and notes", async () => {
  const { run, sent } = withConnect(functions(), {
    body: {
      ...ada,
      addresses: [
        {
          city: "Exampleton",
          country: "Nowhere",
          formattedValue: "1 Example Row\nExampleton EX1\nNowhere",
          postalCode: "EX1",
          streetAddress: "1 Example Row",
          type: "home",
        },
      ],
      biographies: [
        { contentType: "TEXT_PLAIN", value: "Met at the engine demo." },
      ],
      birthdays: [
        { date: { day: 10, month: 12, year: 1815 } },
        { date: { day: 10, month: 12 }, text: "10 December" },
      ],
      photos: [
        { default: true, url: "https://lh3.googleusercontent.com/default" },
        { url: "https://lh3.googleusercontent.com/ada" },
      ],
    },
    status: 200,
  });
  const result = await run(
    call(getPerson, { account: "work", resource_name: "people/c111" })
  );
  assert.deepEqual(sent, [
    {
      account: "work",
      method: "GET",
      path: "/v1/people/c111",
      query: {
        personFields:
          "names,emailAddresses,phoneNumbers,organizations,photos,addresses,birthdays,biographies",
      },
      service: "google-contacts",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.equal(
    result.success.photo_url,
    "https://lh3.googleusercontent.com/ada"
  );
  assert.deepEqual(result.success.addresses, [
    {
      city: "Exampleton",
      country: "Nowhere",
      formatted: "1 Example Row\nExampleton EX1\nNowhere",
      postal_code: "EX1",
      region: null,
      street: "1 Example Row",
      type: "home",
    },
  ]);
  assert.deepEqual(result.success.birthdays, [
    { date: "1815-12-10", text: null },
    { date: "--12-10", text: "10 December" },
  ]);
  assert.deepEqual(result.success.biographies, [
    { content_type: "text_plain", value: "Met at the engine demo." },
  ]);
});

await test("a resource name that is not a saved contact never becomes part of the address", async () => {
  const { run, sent } = withConnect(functions(), { body: {}, status: 200 });
  const names = [
    "people/c../me",
    "people/me",
    "../people/c1",
    "otherContacts/c222",
    "people/c1/connections",
  ];
  const results = await Promise.all(
    names.map(
      async (resource_name) => await run(call(getPerson, { resource_name }))
    )
  );
  assert.deepEqual(
    results.map((each) => each._tag),
    names.map(() => "Failure")
  );
  assert.deepEqual(sent, []);
});

await test("listing passes the page, its size and the order, and answers the next page", async () => {
  const { run, sent } = withConnect(functions(), {
    body: {
      connections: [ada],
      nextPageToken: "p2",
      totalItems: 42,
      totalPeople: 42,
    },
    status: 200,
  });
  const result = await run(
    call(listPeople, { limit: 1, page_token: "p1", sort: "recently_changed" })
  );
  assert.deepEqual(sent, [
    {
      method: "GET",
      path: "/v1/people/me/connections",
      query: {
        pageSize: "1",
        pageToken: "p1",
        personFields: "names,emailAddresses,phoneNumbers,organizations,photos",
        sortOrder: "LAST_MODIFIED_DESCENDING",
      },
      service: "google-contacts",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.equal(result.success.next_page_token, "p2");
  assert.equal(result.success.total, 42);
  assert.deepEqual(
    result.success.people.map((each) => each.resource_name),
    ["people/c111"]
  );
});

await test("an account without contacts is an empty last page", async () => {
  const { run } = withConnect(functions(), { body: {}, status: 200 });
  const result = await run(call(listPeople, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    next_page_token: null,
    people: [],
    total: null,
  });
});

await test("Google's error message reaches the caller", async () => {
  const { run } = withConnect(functions(), {
    body: { error: { code: 404, message: "Requested entity was not found." } },
    status: 404,
  });
  const result = await run(call(getPerson, { resource_name: "people/c404" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.equal(
    result.failure.message,
    "Google Contacts answered HTTP 404: Requested entity was not found."
  );
});

await test("wide events carry counts and ids, never the search, names, email addresses or numbers", async () => {
  const events: WideEvent[] = [];
  const connect = serve(
    implement(request, (sent) =>
      Effect.sync(() => ({ account: sent.account ?? "work", ...google(sent) }))
    )
  );
  const layer = Layer.mergeAll(
    functions([
      account("personal", ["google-contacts"]),
      account("work", ["google-contacts"]),
    ]),
    connect
  ).pipe(
    Layer.provideMerge(
      testLayer({
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const result = await Effect.runPromise(
    Effect.result(call(searchPeople, { query: "ada" })).pipe(
      Effect.provide(layer)
    )
  );
  assert.ok(result._tag === "Success");
  await Effect.runPromise(
    waitFor("the search's wide event", () =>
      events.some((each) => "people" in each)
    )
  );
  const event = events.find((each) => "people" in each);
  assert.deepEqual(event?.people, {
    found: 4,
    other_contacts: 2,
    warm_ups: 4,
  });
  const written = JSON.stringify(events);
  for (const secret of [
    "Ada",
    '"ada"',
    "Lovelace",
    "@example.com",
    "+41",
    "Analytical",
  ]) {
    assert.ok(!written.includes(secret), `${secret} reached a wide event`);
  }
});
