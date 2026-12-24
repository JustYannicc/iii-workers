// Contacts written as Google CSV, with the header Google Contacts' Export writes.
// Google publishes no export header, so it comes from current exports people show:
// - Microsoft Q&A, March 2026, a Google Contacts export's columns, in order, from First Name to
//   Website 1 - Value: https://learn.microsoft.com/en-us/answers/questions/5826177/issues-importing-exported-google-contacts-csv-into
// - Helpful Tech Notes, the same header with five e-mails, nine phones and three addresses:
//   https://helpfultechnotes.com/guide/614
// - Google's import help, which names Event, Relation and Custom Field <n> - Label/Value and the
//   " ::: " between labels: https://support.google.com/contacts/answer/15147365
// Neither export shows where Event, Relation, Custom Field and IM columns go, nor the IM columns'
// names; they follow Website here, named like the rest (IM 1 - Label, - Service, - Value, as the
// older export's IM 1 - Type, - Service, - Value). Numbered columns run to the most any person has.
import type { PersonDetails } from "../contracts/person.ts";
import type { Kind } from "./types.ts";
import { labelNames, nicknamesOf, shownType } from "./types.ts";

const CRLF = "\r\n";

/** A cell as RFC 4180 writes it: quoted, quotes doubled, when it holds a comma, quote or break. */
// Cells that look like formulas (=, +, -, @) are written as they are: escaping them would change
// the data when the file is imported again.
const cellOf = (text: string) =>
  /[",\r\n]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text;

/** Rows as CSV text, each ended by CRLF. */
export const csvOf = (rows: readonly (readonly string[])[]) =>
  rows.map((row) => `${row.map(cellOf).join(",")}${CRLF}`).join("");

const shown = (kind: Kind, type: string | null) =>
  type === null ? "" : shownType(kind, type);

/** The first birthday with a date, as YYYY-MM-DD or --MM-DD. */
export const firstDate = (person: PersonDetails) =>
  person.birthdays.find(({ date }) => date !== null)?.date ?? "";

/** Every note, a blank line between them. */
export const notesOf = (person: PersonDetails) =>
  person.biographies
    .map(({ value }) => value)
    .filter((value) => value !== "")
    .join("\n\n");

type Read = (
  person: PersonDetails,
  groupNames: ReadonlyMap<string, string>
) => string | null | undefined;

const GOOGLE_COLUMNS: readonly (readonly [string, Read])[] = [
  ["First Name", (person) => person.name_parts?.given],
  ["Middle Name", (person) => person.name_parts?.middle],
  ["Last Name", (person) => person.name_parts?.family],
  ["Phonetic First Name", (person) => person.name_parts?.phonetic_given],
  ["Phonetic Middle Name", (person) => person.name_parts?.phonetic_middle],
  ["Phonetic Last Name", (person) => person.name_parts?.phonetic_family],
  ["Name Prefix", (person) => person.name_parts?.prefix],
  ["Name Suffix", (person) => person.name_parts?.suffix],
  ["Nickname", (person) => nicknamesOf(person).join(" ::: ")],
  // Google's People API neither reads nor writes File As, so the column stays empty.
  ["File As", () => ""],
  ["Organization Name", (person) => person.organizations[0]?.name],
  ["Organization Title", (person) => person.organizations[0]?.title],
  ["Organization Department", (person) => person.organizations[0]?.department],
  ["Birthday", firstDate],
  ["Notes", notesOf],
  ["Photo", (person) => person.photo_url],
  [
    "Labels",
    (person, groupNames) => labelNames(person.labels, groupNames).join(" ::: "),
  ],
];

interface Repeated {
  readonly title: string;
  readonly fields: readonly string[];
  readonly entries: (person: PersonDetails) => readonly (readonly string[])[];
}

const GOOGLE_REPEATED: readonly Repeated[] = [
  {
    entries: (person) =>
      person.emails.map(({ type, value }) => [shown("email", type), value]),
    fields: ["Label", "Value"],
    title: "E-mail",
  },
  {
    entries: (person) =>
      person.phones.map(({ type, value }) => [shown("phone", type), value]),
    fields: ["Label", "Value"],
    title: "Phone",
  },
  {
    entries: (person) =>
      person.addresses.map((address) =>
        [
          shown("address", address.type),
          address.formatted,
          address.street,
          address.city,
          address.po_box,
          address.region,
          address.postal_code,
          address.country,
          address.extended,
        ].map((part) => part ?? "")
      ),
    fields: [
      "Label",
      "Formatted",
      "Street",
      "City",
      "PO Box",
      "Region",
      "Postal Code",
      "Country",
      "Extended Address",
    ],
    title: "Address",
  },
  {
    entries: (person) =>
      person.websites.map(({ type, value }) => [shown("website", type), value]),
    fields: ["Label", "Value"],
    title: "Website",
  },
  {
    entries: (person) =>
      person.events.flatMap(({ date, type }) =>
        date === null ? [] : [[shown("event", type), date]]
      ),
    fields: ["Label", "Value"],
    title: "Event",
  },
  {
    entries: (person) =>
      person.relations.map((each) => [
        shown("relation", each.type),
        each.person,
      ]),
    fields: ["Label", "Value"],
    title: "Relation",
  },
  {
    entries: (person) =>
      person.custom_fields.map(({ key, value }) => [key, value]),
    fields: ["Label", "Value"],
    title: "Custom Field",
  },
  {
    entries: (person) =>
      person.chat.map(({ protocol, type, username }) => [
        shown("chat", type),
        shown("protocol", protocol),
        username,
      ]),
    fields: ["Label", "Service", "Value"],
    title: "IM",
  },
];

const mostOf = (repeated: Repeated, people: readonly PersonDetails[]) => {
  let most = 0;
  for (const person of people) {
    most = Math.max(most, repeated.entries(person).length);
  }
  return most;
};

/** People as Google CSV. */
export const googleCsvOf = (
  people: readonly PersonDetails[],
  groupNames: ReadonlyMap<string, string>
) => {
  const counts = GOOGLE_REPEATED.map((repeated) => mostOf(repeated, people));
  const numbered = (each: (repeated: Repeated, n: number) => string[]) =>
    GOOGLE_REPEATED.flatMap((repeated, index) =>
      Array.from({ length: counts[index] ?? 0 }, (_, n) =>
        each(repeated, n)
      ).flat()
    );
  const header = [
    ...GOOGLE_COLUMNS.map(([title]) => title),
    ...numbered(({ fields, title }, n) =>
      fields.map((field) => `${title} ${n + 1} - ${field}`)
    ),
  ];
  const rows = people.map((person) => [
    ...GOOGLE_COLUMNS.map(([, read]) => read(person, groupNames) ?? ""),
    ...numbered(({ entries, fields }, n) => [
      ...(entries(person)[n] ?? fields.map(() => "")),
    ]),
  ]);
  return csvOf([header, ...rows]);
};
