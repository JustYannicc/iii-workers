// The handlers: each asks the People API through connect, decodes what Google answers and shapes
// it into the function's output. Wide events get counts and ids, never names, addresses or numbers.
import { Array as Arr, Clock, Effect, Schema } from "effect";
import { everyAccount, getMany } from "google-suite";
import { EvlogLogger, implement } from "iii-effect";

import { heldTo, NotWhatWasApproved } from "./asks.ts";
import { isCalled, isKnownAs } from "./called.ts";
import type { Called, KnownAs } from "./called.ts";
import { getPeople, getPerson, listPeople, searchPeople } from "./contracts.ts";
import {
  DETAIL_FIELDS,
  detailsOf,
  GooglePerson,
  LIST_FIELDS,
  personOf,
  PersonResponse,
  Text,
} from "./person.ts";
import { askedAt, SearchCache } from "./search-cache.ts";
import { directory, directoryAccount, service } from "./service.ts";
import { warmOnce } from "./warm-up.ts";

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
 * One source of one account: the warm-up the first time this worker searches it (or waiting for
 * the one under way), then the search. A failed warm-up is forgotten, so the next search sends it again.
 */
const searchSource = (
  source: Source,
  account: string | undefined,
  query: string,
  limit: number
) =>
  Effect.gen(function* searchOne() {
    const { fields, path } = SOURCES[source];
    const warmUp = yield* warmOnce(
      account,
      source,
      service.send({
        account,
        method: "GET",
        path,
        query: { query: "", readMask: fields },
      })
    );
    const key = JSON.stringify([account ?? null, source]);
    const cache = yield* SearchCache;
    if (warmUp) {
      askedAt(cache, key, yield* Clock.currentTimeMillis);
    }
    const at = yield* Clock.currentTimeMillis;
    const answer = yield* service
      .send({
        account,
        method: "GET",
        path,
        query: { pageSize: limit, query, readMask: fields },
      })
      .pipe(service.as(SearchResponse));
    // Noted once Google answered: a request that failed filled nothing.
    const isReady = askedAt(cache, key, at);
    return {
      isReady,
      people: (answer.results ?? []).map(({ person }) => ({
        source,
        ...personOf(person),
      })),
      source,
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
    const early = results.flatMap(({ account, value }) =>
      value.some((each) => !each.isReady) ? [account] : []
    );
    const possibly_more = results.flatMap(({ account, value }) =>
      value.flatMap((each) =>
        each.people.length >= limit ? [{ account, source: each.source }] : []
      )
    );
    return {
      missed,
      people,
      possibly_more,
      ...(early.length > 0 && { search_again: early }),
    };
  })
);

/** A person by resource name (people/<id>): its id in params, and a method of it in `suffix`. */
export const personAt = (resourceName: string, suffix = "") => ({
  params: { person: resourceName.slice("people/".length) },
  path: `/v1/people/{person}${suffix}`,
});

/** A directory person's name is people/ and digits; a saved contact's is people/c and an id. */
const isDirectoryPerson = (resourceName: string) =>
  /^people\/\d+$/u.test(resourceName);

/**
 * One person as Google answers it, read with `fields`. A directory person is read through the
 * directory service, whose sign-in holds the scope Google asks for them.
 */
export const readPerson = (
  account: string | undefined,
  resourceName: string,
  fields: string = DETAIL_FIELDS
) => {
  const query = { personFields: fields };
  const person = personAt(resourceName);
  return isDirectoryPerson(resourceName)
    ? directoryAccount(account).pipe(
        Effect.flatMap((chosen) =>
          directory.send({ account: chosen, method: "GET", ...person, query })
        ),
        directory.as(GooglePerson)
      )
    : service
        .send({ account, method: "GET", ...person, query })
        .pipe(service.as(GooglePerson));
};

/** What a contact is told by. */
export const CALLED_FIELDS = "names,emailAddresses,phoneNumbers,organizations";

/**
 * Fails with NotWhatWasApproved unless each contact is called now what the person read. Read as
 * google-contacts::people::get does: the name may be the person's profile's. One that Google answers
 * under another resource name than asked is not taken for the contact the person read: such a name
 * "can change when adding or removing fields that link a contact and profile"
 * (https://developers.google.com/people/api/rest/v1/PersonResponse).
 */
export const stillCalled = Effect.fnUntraced(function* stillCalled(
  account: string | undefined,
  resourceNames: readonly string[],
  names: readonly Called[]
) {
  const now = yield* Effect.forEach(
    resourceNames,
    (each) => readPerson(account, each, CALLED_FIELDS),
    { concurrency: 8 }
  );
  yield* heldTo(
    "other_name",
    now.every(
      (person, at) =>
        person.resourceName === resourceNames[at] &&
        isCalled(personOf(person), names[at] ?? null)
    )
  );
});

// https://developers.google.com/people/api/rest/v1/people/getBatchGet#response-body
const PeopleResponse = Schema.Struct({
  responses: Schema.optionalKey(Schema.Array(PersonResponse)),
});

/** "There is a maximum of 200 resource names": people/getBatchGet, resourceNames[]. */
const MOST_READ = 200;

/**
 * Fails with NotWhatWasApproved unless Google gives every one of these contacts and says each is
 * called and known now as the person read. What Google answers belongs to the name it says was asked
 * for: nothing says that the answers come in the order of the names. A contact it answers under
 * another name than asked, or twice, is not taken for the one the person read: "May be different than
 * the resource name on the returned person" (people/v1/PersonResponse, requestedResourceName).
 */
export const stillKnown = Effect.fnUntraced(function* stillKnown(
  account: string | undefined,
  contacts: readonly (KnownAs & { readonly resource_name: string })[]
) {
  const answers = yield* Effect.forEach(
    Arr.chunksOf(contacts, MOST_READ),
    (some) =>
      getMany(service, {
        account,
        name: "resourceNames",
        path: "/v1/people:batchGet",
        query: { personFields: CALLED_FIELDS },
        values: some.map((each) => each.resource_name),
      }).pipe(service.as(PeopleResponse))
  );
  const now = Map.groupBy(
    answers.flatMap(({ responses = [] }) => responses),
    ({ requestedResourceName }) => requestedResourceName
  );
  const others = contacts.filter((each) => {
    const [answer, ...more] = now.get(each.resource_name) ?? [];
    return !(
      more.length === 0 &&
      (answer?.status?.code ?? 0) === 0 &&
      answer?.person?.resourceName === each.resource_name &&
      isKnownAs(personOf(answer.person), each)
    );
  });
  if (others.length > 0) {
    return yield* new NotWhatWasApproved({
      reason: "other_contacts",
      resource_names: others.map((each) => each.resource_name),
    });
  }
});

export const getPersonLive = implement(getPerson, (input) =>
  Effect.gen(function* get() {
    const log = yield* EvlogLogger;
    const person = yield* readPerson(input.account, input.resource_name);
    log.set({ people: { resource_name: input.resource_name } });
    return detailsOf(person);
  })
);

// Each person is read on its own, a few at a time: some may be the directory's, which has a sign-in
// of its own, and Google's own refusal says which name it does not know.
export const getPeopleLive = implement(getPeople, (input) =>
  Effect.gen(function* readSeveral() {
    const log = yield* EvlogLogger;
    const answers = yield* Effect.forEach(
      input.resource_names,
      (name) =>
        readPerson(input.account, name).pipe(
          Effect.map((person) => ({ person: detailsOf(person) })),
          // Only a name Google does not know is missing; any other refusal is the caller's.
          Effect.catchTag("ServiceRefused", (refused) =>
            refused.status === 404
              ? Effect.succeed({
                  missing: { reason: refused.message, resource_name: name },
                })
              : Effect.fail(refused)
          )
        ),
      { concurrency: 8 }
    );
    const people = answers.flatMap((each) =>
      "person" in each ? [each.person] : []
    );
    const missing = answers.flatMap((each) =>
      "missing" in each ? [each.missing] : []
    );
    log.set({
      people: { asked: input.resource_names.length, missing: missing.length },
    });
    return { missing, people };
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

/**
 * Every saved contact read with `fields`, page by page, up to `most`, from Google's page token
 * `start` when given; `next` is where the rest starts, null when none is left.
 */
export const readEveryone = (
  account: string | undefined,
  most: number,
  fields: string,
  start?: string
) =>
  Effect.gen(function* everyone() {
    const people: GooglePerson[] = [];
    let token: string | undefined = start;
    do {
      const page = yield* service
        .send({
          account,
          method: "GET",
          path: "/v1/people/me/connections",
          query: {
            pageSize: Math.min(1000, most - people.length),
            pageToken: token,
            personFields: fields,
          },
        })
        .pipe(service.as(ConnectionsResponse));
      people.push(...(page.connections ?? []));
      token = page.nextPageToken;
    } while (token !== undefined && people.length < most);
    return { complete: token === undefined, next: token ?? null, people };
  });
