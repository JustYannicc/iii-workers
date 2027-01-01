import { isServiceAccount, listAccounts } from "connect/contracts";
import { defineService, suites } from "connect/service";
// How Google Contacts signs people in and where its API (the People API) lives. Contacts is one
// service of the Google suite: one Google sign-in serves it, Gmail, Drive and the rest.
//
// The Workspace directory is a second service on the same origin, turned on by itself: its
// scope is for a Workspace organization's people, and a sign-in that asks for a scope an account
// cannot grant would keep Contacts off for every personal Google account.
import { Effect } from "effect";
import { call } from "iii-effect";

import { WITHOUT_TOOL } from "./without-tool.ts";

export const service = defineService(
  suites.google({
    limits: "none",
    base_url: "https://people.googleapis.com",
    about: "Look up and change saved contacts",
    id: "google-contacts",
    vendor_reads: [
      "google-contacts::people::search",
      "google-contacts::people::get",
      "google-contacts::groups::list",
    ],
    vendor_sites: ["contacts.google.com"],
    name: "Google Contacts",
    // contacts: read and change saved contacts and groups (it covers contacts.readonly).
    // contacts.other.readonly: other contacts, people a person wrote to but never saved; contacts
    // does not cover them. Each was checked against its method's page in the People API reference.
    scopes: [
      "https://www.googleapis.com/auth/contacts",
      "https://www.googleapis.com/auth/contacts.other.readonly",
    ],
  }),
  { withoutTool: WITHOUT_TOOL }
);

export const directory = defineService(
  suites.google({
    limits: "none",
    base_url: "https://people.googleapis.com",
    about: "Look up colleagues",
    limited_to: "Only for Google Workspace accounts",
    workspace_only: true,
    id: "google-contacts-directory",
    vendor_reads: [
      "google-contacts::directory::search",
      "google-contacts::directory::list",
    ],
    vendor_sites: ["contacts.google.com"],
    name: "Google Contacts directory",
    // An import turns it on only when it names it.
    opt_in: true,
    // people.searchDirectoryPeople, people.listDirectoryPeople, and people.get of a directory
    // person: https://developers.google.com/people/api/rest/v1/people/searchDirectoryPeople
    scopes: ["https://www.googleapis.com/auth/directory.readonly"],
  }),
  { withoutTool: WITHOUT_TOOL }
);

/**
 * The account a directory call goes to: the one named, or with none named, a connected account
 * that has the directory turned on (the suite's default among them first), so a call without an
 * account never lands on a personal default account that has no directory. With none, the
 * default account is asked, and connect's own failure says how to turn the directory on.
 */
export const directoryAccount = (account: string | undefined) =>
  account === undefined
    ? call(listAccounts, { service: "google" }).pipe(
        Effect.map(
          ({ accounts }) =>
            accounts
              .filter(isServiceAccount)
              .filter(
                (each) =>
                  each.status === "connected" &&
                  each.services.includes(directory.id)
              )
              .toSorted((a, b) => Number(b.default) - Number(a.default))[0]
              ?.account
        ),
        // Connect not answering: ask without a name, and connect's failure comes back as usual.
        Effect.catchTag("CallFailed", () => Effect.succeed(undefined))
      )
    : Effect.succeed(account);
