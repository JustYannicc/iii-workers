// How Google Contacts signs people in and where its API (the People API) lives. Contacts is one
// service of the Google suite: one Google sign-in serves it, Gmail, Drive and the rest.
import { defineService, suites } from "signalbox-connect/service";

export const service = defineService(
  suites.google({
    base_url: "https://people.googleapis.com",
    id: "google-contacts",
    name: "Google Contacts",
    // Reading only: saved contacts, and "other contacts" (people a person wrote to but never
    // saved), which have a scope of their own. Creating, changing or deleting contacts asks for
    // https://www.googleapis.com/auth/contacts, and every account signs in again.
    scopes: [
      "https://www.googleapis.com/auth/contacts.readonly",
      "https://www.googleapis.com/auth/contacts.other.readonly",
    ],
  })
);
