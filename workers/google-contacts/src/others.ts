// The handlers for other contacts and the Workspace directory.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  copyOtherContact,
  listDirectory,
  listOtherContacts,
  searchDirectory,
} from "./contracts.ts";
import {
  DETAIL_FIELDS,
  detailsOf,
  GooglePerson,
  LIST_FIELDS,
  personOf,
  Text,
} from "./person.ts";
import { service } from "./service.ts";

// otherContacts.list's readMask for the CONTACT source allows these (no organizations).
const OTHER_FIELDS = "names,emailAddresses,phoneNumbers,photos";

const DIRECTORY_SOURCES = {
  profiles: "DIRECTORY_SOURCE_TYPE_DOMAIN_PROFILE",
  shared_contacts: "DIRECTORY_SOURCE_TYPE_DOMAIN_CONTACT",
} as const;

export const listOtherContactsLive = implement(listOtherContacts, (input) =>
  Effect.gen(function* list() {
    const log = yield* EvlogLogger;
    // https://developers.google.com/people/api/rest/v1/otherContacts/list#response-body
    const answer = yield* service
      .send({
        account: input.account,
        method: "GET",
        path: "/v1/otherContacts",
        query: {
          pageSize: input.limit ?? 100,
          pageToken: input.page_token,
          readMask: OTHER_FIELDS,
        },
      })
      .pipe(
        service.as(
          Schema.Struct({
            nextPageToken: Text,
            otherContacts: Schema.optionalKey(Schema.Array(GooglePerson)),
            totalSize: Schema.optionalKey(Schema.Int),
          })
        )
      );
    const people = (answer.otherContacts ?? []).map(personOf);
    log.set({ other_contacts: { listed: people.length } });
    return {
      next_page_token: answer.nextPageToken ?? null,
      people,
      total: answer.totalSize ?? null,
    };
  })
);

export const copyOtherContactLive = implement(copyOtherContact, (input) =>
  Effect.gen(function* copy() {
    const log = yield* EvlogLogger;
    const id = input.resource_name.slice("otherContacts/".length);
    const person = yield* service
      .send({
        account: input.account,
        body: {
          copyMask: "emailAddresses,names,phoneNumbers",
          readMask: DETAIL_FIELDS,
        },
        method: "POST",
        path: `/v1/otherContacts/${encodeURIComponent(id)}:copyOtherContactToMyContactsGroup`,
      })
      .pipe(service.as(GooglePerson));
    log.set({
      other_contacts: {
        copied: input.resource_name,
        saved_as: person.resourceName,
      },
    });
    return detailsOf(person);
  })
);

// https://developers.google.com/people/api/rest/v1/people/searchDirectoryPeople#response-body
const DirectoryAnswer = Schema.Struct({
  nextPageToken: Text,
  people: Schema.optionalKey(Schema.Array(GooglePerson)),
  totalSize: Schema.optionalKey(Schema.Int),
});

export const searchDirectoryLive = implement(searchDirectory, (input) =>
  Effect.gen(function* search() {
    const log = yield* EvlogLogger;
    const answer = yield* service
      .send({
        account: input.account,
        method: "GET",
        path: "/v1/people:searchDirectoryPeople",
        query: {
          pageSize: input.limit ?? 20,
          pageToken: input.page_token,
          query: input.query,
          readMask: LIST_FIELDS,
          sources: DIRECTORY_SOURCES[input.source ?? "profiles"],
        },
      })
      .pipe(service.as(DirectoryAnswer));
    const people = (answer.people ?? []).map(personOf);
    log.set({
      directory: { found: people.length, source: input.source ?? "profiles" },
    });
    return {
      next_page_token: answer.nextPageToken ?? null,
      people,
      total: answer.totalSize ?? null,
    };
  })
);

export const listDirectoryLive = implement(listDirectory, (input) =>
  Effect.gen(function* list() {
    const log = yield* EvlogLogger;
    // https://developers.google.com/people/api/rest/v1/people/listDirectoryPeople#response-body
    const answer = yield* service
      .send({
        account: input.account,
        method: "GET",
        path: "/v1/people:listDirectoryPeople",
        query: {
          pageSize: input.limit ?? 100,
          pageToken: input.page_token,
          readMask: LIST_FIELDS,
          sources: DIRECTORY_SOURCES[input.source ?? "profiles"],
        },
      })
      .pipe(service.as(DirectoryAnswer));
    const people = (answer.people ?? []).map(personOf);
    log.set({
      directory: { listed: people.length, source: input.source ?? "profiles" },
    });
    return { next_page_token: answer.nextPageToken ?? null, people };
  })
);
