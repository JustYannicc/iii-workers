// What importer.ts says, by phrase id: connect's own words, rendered by said.ts. No phrase names
// an export's reference, an account's label, a site or a person.
import type { Phrases } from "../said-spec.ts";

export const importerPhrases = {
  "importer.not-export":
    "This is not an export: name it IMPORT_<something>, a secret made for this import.",
  "importer.shared":
    "This is not an export given to connect alone: keep it in the secret store with connect as its only reader.",
  "importer.store-silent":
    "connect could not read the export: the secret store did not answer",
  "importer.not-found": "The export is not in the secret store.",
  "importer.no-longer-accepted":
    "{{suite}} no longer accepts that sign-in ({{code}}); it has to be signed in again.",
  "importer.unreachable":
    "{{suite}} could not be reached to check the sign-in: {{why}}",
  "importer.no-new-token":
    "{{suite}} renewed the sign-in without a new refresh token, and the one it replaced is spent.",
  "importer.renewed-not-kept":
    "The sign-in was renewed, but its new refresh token could not be kept where the export was or beside it; it has to be signed in again.",
  "importer.id-token":
    "A refresh token alone cannot identify your {{service}} account. Sign in through Connections to get an ID token.",
  "importer.takes-key":
    "{{service}} is connected with a key, not a sign-in: use connect::accounts::link.",
  "importer.set-app":
    "Set the OAuth app this sign-in was issued to with connect::clients::set first; {{suite}} has {{has}} here.",
  "importer.app-none": "none",
  "importer.app-another": "another",
  "importer.parked":
    "The renewed sign-in is kept beside the export, under its name followed by _RENEWED: import from there.",
  "importer.nothing-granted":
    "That sign-in was not granted what any {{suite}} service here needs.",
  "importer.no-identity": "{{suite}} would not say who signed in.",
  "importer.other-site":
    "This account is connected to another address now. Give this one a name of its own.",
  "importer.wrong-person":
    "This account is another person's, not the one this sign-in is for.",
  "importer.already-connected":
    "Whoever this sign-in is for is already connected as another account of {{suite}}.",
  "importer.not-saved":
    "The sign-in could not be saved here; the export still holds it, so the import can be tried again.",
} as const satisfies Phrases<"importer">;
