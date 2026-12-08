// Contacts as files, the way Google Contacts' Export and Import handle them: vCard, Google CSV and
// Outlook CSV out, vCard or CSV in. Only the conversion; reading and writing contacts is elsewhere.
import type { PersonDetails } from "./contracts/person.ts";
import { importCsv } from "./formats/csv-read.ts";
import { googleCsvOf } from "./formats/csv.ts";
import { outlookCsvOf } from "./formats/outlook-csv.ts";
import type { Imported } from "./formats/shared.ts";
import { importVcard } from "./formats/vcard-read.ts";
import { vcardOf } from "./formats/vcard.ts";

export type { Imported } from "./formats/shared.ts";

const WRITERS = {
  google_csv: googleCsvOf,
  outlook_csv: outlookCsvOf,
  vcard: vcardOf,
} as const;

/**
 * People as a file's text. `groupNames` maps a label's resource name to the name people see, for
 * the CSV Labels and the vCard CATEGORIES; contactGroups/myContacts is left out, as every saved
 * contact is in it and Google's import puts every contact there again.
 */
export const exportPeople = (
  people: readonly PersonDetails[],
  format: keyof typeof WRITERS,
  groupNames: ReadonlyMap<string, string>
): string => WRITERS[format](people, groupNames);

/**
 * The contacts a file holds, as fields a write accepts, and the entries that hold none: `index`
 * counts from 0, cards of a vCard and rows after a CSV's header. Labels (CATEGORIES, Labels,
 * Categories) are not read, since a label needs a group's resource name.
 */
export const importPeople = (text: string, format: "vcard" | "csv"): Imported =>
  format === "vcard" ? importVcard(text) : importCsv(text);
