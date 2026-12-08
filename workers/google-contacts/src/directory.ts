// The Workspace directory: the people and shared contacts of a person's organization, through
// the directory service (google-contacts-directory), which only Workspace accounts turn on.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { listDirectory, searchDirectory } from "./contracts/directory.ts";
import { GooglePerson, LIST_FIELDS, personOf, Text } from "./person.ts";
import { directory, directoryAccount } from "./service.ts";

const DIRECTORY_SOURCES = {
  profiles: "DIRECTORY_SOURCE_TYPE_DOMAIN_PROFILE",
  shared_contacts: "DIRECTORY_SOURCE_TYPE_DOMAIN_CONTACT",
} as const;

// https://developers.google.com/people/api/rest/v1/people/searchDirectoryPeople#response-body
const DirectoryAnswer = Schema.Struct({
  nextPageToken: Text,
  people: Schema.optionalKey(Schema.Array(GooglePerson)),
  totalSize: Schema.optionalKey(Schema.Int),
});

export const searchDirectoryLive = implement(searchDirectory, (input) =>
  Effect.gen(function* search() {
    const log = yield* EvlogLogger;
    const account = yield* directoryAccount(input.account);
    const answer = yield* directory
      .send({
        account,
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
      .pipe(directory.as(DirectoryAnswer));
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
    const account = yield* directoryAccount(input.account);
    const answer = yield* directory
      .send({
        account,
        method: "GET",
        path: "/v1/people:listDirectoryPeople",
        query: {
          pageSize: input.limit ?? 100,
          pageToken: input.page_token,
          readMask: LIST_FIELDS,
          sources: DIRECTORY_SOURCES[input.source ?? "profiles"],
        },
      })
      .pipe(directory.as(DirectoryAnswer));
    const people = (answer.people ?? []).map(personOf);
    log.set({
      directory: { listed: people.length, source: input.source ?? "profiles" },
    });
    return { next_page_token: answer.nextPageToken ?? null, people };
  })
);
