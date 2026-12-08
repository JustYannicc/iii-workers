// How Google Contacts signs people in and where its API (the People API) lives. Contacts is one
// service of the Google suite: one Google sign-in serves it, Gmail, Drive and the rest.
//
// The Workspace directory is a second service on the same origin, turned on by itself: its
// scope is for a Workspace organization's people, and a sign-in that asks for a scope an account
// cannot grant would keep Contacts off for every personal Google account.
import { defineService, suites } from "signalbox-connect/service";

export const service = defineService(
  suites.google({
    base_url: "https://people.googleapis.com",
    id: "google-contacts",
    name: "Google Contacts",
    // contacts: read and change saved contacts and groups (it covers contacts.readonly).
    // contacts.other.readonly: other contacts, people a person wrote to but never saved; contacts
    // does not cover them. Each was checked against its method's page in the People API reference.
    scopes: [
      "https://www.googleapis.com/auth/contacts",
      "https://www.googleapis.com/auth/contacts.other.readonly",
    ],
  })
);

export const directory = defineService(
  suites.google({
    base_url: "https://people.googleapis.com",
    id: "google-contacts-directory",
    name: "Google Contacts directory",
    // Left unticked on connect's page: only a Workspace account has a directory.
    opt_in: true,
    // people.searchDirectoryPeople, people.listDirectoryPeople, and people.get of a directory
    // person: https://developers.google.com/people/api/rest/v1/people/searchDirectoryPeople
    scopes: ["https://www.googleapis.com/auth/directory.readonly"],
  })
);
