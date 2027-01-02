import { AccountLabel } from "connect/contracts";
// The Workspace directory: the people and shared contacts of a person's organization. A service of
// its own (google-contacts-directory), turned on only for Workspace accounts, so its scope never
// keeps Google Contacts off for a personal account.
import { Schema } from "effect";
import { reads } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { directory } from "../service.ts";
import { Person } from "./person.ts";
import { NextPage, Total } from "./shared.ts";

const { Failure } = directory;

const account = Schema.optionalKey(
  AccountLabel.annotate({
    description:
      "Which connected Google account to use, such as work: a Workspace account with Google Contacts directory turned on. Left out, a connected account that has it on.",
  })
);

const Page = {
  limit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ maximum: 1000, minimum: 1 })).annotate({
      description: "Most people to return, 100 unless given.",
    })
  ),
  page_token: Schema.optionalKey(Schema.String),
};

export const DirectorySource = Schema.Literals([
  "profiles",
  "shared_contacts",
]).annotate({
  description:
    "profiles: the organization's people. shared_contacts: contacts the organization shares with everyone in it. profiles unless given.",
});

export const searchDirectory = defineFunction({
  title: "Search your organization's people",
  ...reads,
  description:
    "Finds people in the Workspace directory of a Google account's organization by the start of a name, email address or phone number. Works only for Workspace accounts.",
  error: Failure,
  id: "google-contacts::directory::search",
  input: Schema.Struct({
    account,
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 500, minimum: 1 })).annotate(
        {
          description: "Most people to return, 20 unless given.",
        }
      )
    ),
    page_token: Schema.optionalKey(Schema.String),
    query: Schema.NonEmptyString,
    source: Schema.optionalKey(DirectorySource),
  }),
  output: Schema.Struct({
    next_page_token: NextPage,
    people: Schema.Array(Person),
    total: Total,
  }),
});

export const listDirectory = defineFunction({
  title: "List your organization's people",
  ...reads,
  description:
    "Lists the Workspace directory of a Google account's organization, a page at a time. Works only for Workspace accounts.",
  error: Failure,
  id: "google-contacts::directory::list",
  input: Schema.Struct({
    account,
    ...Page,
    source: Schema.optionalKey(DirectorySource),
  }),
  output: Schema.Struct({
    next_page_token: NextPage,
    people: Schema.Array(Person),
  }),
});
