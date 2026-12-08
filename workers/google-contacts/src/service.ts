// How Google Contacts signs people in and where its API (the People API) lives. Contacts is one
// service of the Google suite: one Google sign-in serves it, Gmail, Drive and the rest.
import { defineService, suites } from "signalbox-connect/service";

export const service = defineService(
  suites.google({
    base_url: "https://people.googleapis.com",
    id: "google-contacts",
    name: "Google Contacts",
    // contacts: read and change saved contacts and groups (it covers contacts.readonly).
    // contacts.other.readonly: other contacts, people a person wrote to but never saved; contacts
    // does not cover them. directory.readonly: the Workspace directory of the person's
    // organization. Each was checked against its method's page in the People API reference.
    scopes: [
      "https://www.googleapis.com/auth/contacts",
      "https://www.googleapis.com/auth/contacts.other.readonly",
      "https://www.googleapis.com/auth/directory.readonly",
    ],
  })
);
