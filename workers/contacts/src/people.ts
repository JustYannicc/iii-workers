// The handlers: each asks the People API through connect, decodes what Google answers and shapes
// it into the function's output. Wide events get counts and ids, never names, addresses or numbers.
import { Effect, Schema } from "effect";
import { everyAccount } from "google-suite";
import { EvlogLogger, implement } from "iii-effect";

import { getPerson, listPeople, searchPeople } from "./contracts.ts";
import { detailsOf, GooglePerson, personOf, Text } from "./person.ts";
import { service } from "./service.ts";
import { WarmedUp, warmUpKey } from "./warm-up.ts";

// https://developers.google.com/people/api/rest/v1/SearchResponse
const SearchResponse = Schema.Struct({
  results: Schema.optionalKey(
    Schema.Array(Schema.Struct({ person: GooglePerson }))
  ),
});

// https://developers.google.com/people/api/rest/v1/people.connections/list#response-body
const ConnectionsResponse = Schema.Struct({
  connections: Schema.optionalKey(Schema.Array(GooglePerson)),
  nextPageToken: Text,
  totalItems: Schema.optionalKey(Schema.Int),
});

/** What every person in a list is read with. */
const LIST_FIELDS = "names,emailAddresses,phoneNumbers,organizations,photos";
/** And one person on their own. */
const DETAIL_FIELDS = `${LIST_FIELDS},addresses,birthdays,biographies`;

// Each source has its own search, cache and field list: other contacts are read with names, email
// addresses and phone numbers only (otherContacts.search's readMask allows no more).
const SOURCES = {
  contacts: { fields: LIST_FIELDS, path: "/v1/people:searchContacts" },
  other_contacts: {
    fields: "names,emailAddresses,phoneNumbers",
    path: "/v1/otherContacts:search",
  },
} as const;
type Source = keyof typeof SOURCES;

const ORDER = {
  first_name: "FIRST_NAME_ASCENDING",
  last_name: "LAST_NAME_ASCENDING",
  least_recently_changed: "LAST_MODIFIED_ASCENDING",
  recently_changed: "LAST_MODIFIED_DESCENDING",
} as const;

/**
 * One source of one account: the warm-up the first time this worker searches it, then the
 * search. A failed warm-up is not remembered, so the next search warms up again.
 */
const searchSource = (
  source: Source,
  account: string | undefined,
  query: string,
  limit: number
) =>
  Effect.gen(function* searchOne() {
    const warmed = yield* WarmedUp;
    const { fields, path } = SOURCES[source];
    const key = warmUpKey(account, source);
    const warmUp = !warmed.has(key);
    if (warmUp) {
      yield* service.send({
        account,
        method: "GET",
        path,
        query: { query: "", readMask: fields },
      });
      warmed.add(key);
    }
    const answer = yield* service
      .send({
        account,
        method: "GET",
        path,
        query: { pageSize: limit, query, readMask: fields },
      })
      .pipe(service.as(SearchResponse));
    return {
      people: (answer.results ?? []).map(({ person }) => ({
        source,
        ...personOf(person),
      })),
      warmUp,
    };
  });

export const searchPeopleLive = implement(searchPeople, (input) =>
  Effect.gen(function* search() {
    const log = yield* EvlogLogger;
    const limit = input.limit ?? 10;
    const { missed, results } = yield* everyAccount(
      service.id,
      input.account,
      (account) =>
        Effect.all(
          [
            searchSource("contacts", account, input.query, limit),
            searchSource("other_contacts", account, input.query, limit),
          ],
          { concurrency: 2 }
        )
    );
    const people = results.flatMap(({ account, value }) =>
      value.flatMap((each) =>
        each.people.map((person) => ({ account, ...person }))
      )
    );
    const answers = results.flatMap(({ value }) => value);
    log.set({
      people: {
        found: people.length,
        other_contacts: people.filter(
          (each) => each.source === "other_contacts"
        ).length,
        warm_ups: answers.filter((each) => each.warmUp).length,
      },
    });
    return { missed, people };
  })
);

export const getPersonLive = implement(getPerson, (input) =>
  Effect.gen(function* get() {
    const log = yield* EvlogLogger;
    const id = input.resource_name.slice("people/".length);
    const person = yield* service
      .send({
        account: input.account,
        method: "GET",
        path: `/v1/people/${encodeURIComponent(id)}`,
        query: { personFields: DETAIL_FIELDS },
      })
      .pipe(service.as(GooglePerson));
    log.set({ people: { resource_name: input.resource_name } });
    return detailsOf(person);
  })
);

export const listPeopleLive = implement(listPeople, (input) =>
  Effect.gen(function* list() {
    const log = yield* EvlogLogger;
    const answer = yield* service
      .send({
        account: input.account,
        method: "GET",
        path: "/v1/people/me/connections",
        query: {
          pageSize: input.limit ?? 100,
          pageToken: input.page_token,
          personFields: LIST_FIELDS,
          sortOrder: input.sort === undefined ? undefined : ORDER[input.sort],
        },
      })
      .pipe(service.as(ConnectionsResponse));
    const people = (answer.connections ?? []).map(personOf);
    log.set({
      people: {
        listed: people.length,
        more: answer.nextPageToken !== undefined,
      },
    });
    return {
      next_page_token: answer.nextPageToken ?? null,
      people,
      total: answer.totalItems ?? null,
    };
  })
);
