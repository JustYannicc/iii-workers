// Contacts written as Outlook CSV: Google's Outlook export, all 88 columns, as shown on
// https://ronkhar.fr/Informatique/Tutos/Google%20Contacts%20-%20Import%20Export.php (2023) and
// the Google Product Forums thread "GMail Contacts CSV Import Export Format from Google". It holds
// one entry per column, so entries beyond its columns are left out: three e-mails, two home and two
// business phones, one address of each of home, business and other, one website and organization.
// Dates are written as Google CSV writes them (YYYY-MM-DD, --MM-DD without a year), not in a locale's
// form, so the file reads the same everywhere.
import type { PersonDetails } from "../contracts/person.ts";
import { csvOf, firstDate, notesOf } from "./csv.ts";
import { labelNames } from "./types.ts";

const OUTLOOK_HEADER = [
  "First Name",
  "Middle Name",
  "Last Name",
  "Title",
  "Suffix",
  "Initials",
  "Web Page",
  "Gender",
  "Birthday",
  "Anniversary",
  "Location",
  "Language",
  "Internet Free Busy",
  "Notes",
  "E-mail Address",
  "E-mail 2 Address",
  "E-mail 3 Address",
  "Primary Phone",
  "Home Phone",
  "Home Phone 2",
  "Mobile Phone",
  "Pager",
  "Home Fax",
  "Home Address",
  "Home Street",
  "Home Street 2",
  "Home Street 3",
  "Home Address PO Box",
  "Home City",
  "Home State",
  "Home Postal Code",
  "Home Country",
  "Spouse",
  "Children",
  "Manager's Name",
  "Assistant's Name",
  "Referred By",
  "Company Main Phone",
  "Business Phone",
  "Business Phone 2",
  "Business Fax",
  "Assistant's Phone",
  "Company",
  "Job Title",
  "Department",
  "Office Location",
  "Organizational ID Number",
  "Profession",
  "Account",
  "Business Address",
  "Business Street",
  "Business Street 2",
  "Business Street 3",
  "Business Address PO Box",
  "Business City",
  "Business State",
  "Business Postal Code",
  "Business Country",
  "Other Phone",
  "Other Fax",
  "Other Address",
  "Other Street",
  "Other Street 2",
  "Other Street 3",
  "Other Address PO Box",
  "Other City",
  "Other State",
  "Other Postal Code",
  "Other Country",
  "Callback",
  "Car Phone",
  "ISDN",
  "Radio Phone",
  "TTY/TDD Phone",
  "Telex",
  "User 1",
  "User 2",
  "User 3",
  "User 4",
  "Keywords",
  "Mileage",
  "Hobby",
  "Billing Information",
  "Directory Server",
  "Sensitivity",
  "Priority",
  "Private",
  "Categories",
];

// The columns each of Google's phone types goes in, first free one wins; Other Phone takes the rest.
const PHONE_COLUMNS: ReadonlyMap<string, readonly string[]> = new Map([
  ["home", ["Home Phone", "Home Phone 2"]],
  ["homeFax", ["Home Fax"]],
  ["main", ["Primary Phone", "Company Main Phone"]],
  ["mobile", ["Mobile Phone"]],
  ["otherFax", ["Other Fax"]],
  ["pager", ["Pager"]],
  ["work", ["Business Phone", "Business Phone 2"]],
  ["workFax", ["Business Fax"]],
  ["workMobile", ["Mobile Phone"]],
  ["workPager", ["Pager"]],
]);

const ADDRESS_BLOCKS: ReadonlyMap<string, string> = new Map([
  ["home", "Home"],
  ["work", "Business"],
]);

const RELATION_COLUMNS: ReadonlyMap<string, string> = new Map([
  ["assistant", "Assistant's Name"],
  ["child", "Children"],
  ["manager", "Manager's Name"],
  ["referredBy", "Referred By"],
  ["spouse", "Spouse"],
]);

type Cells = Map<string, string>;

const set = (
  cells: Cells,
  column: string,
  value: string | null | undefined
) => {
  if (value !== null && value !== undefined && value !== "") {
    cells.set(column, value);
  }
};

const place = (cells: Cells, columns: readonly string[], value: string) => {
  const free = columns.find((column) => !cells.has(column));
  if (free !== undefined) {
    cells.set(free, value);
  }
};

const putAddresses = (cells: Cells, person: PersonDetails) => {
  const used = new Set<string>();
  for (const address of person.addresses) {
    const preferred = ADDRESS_BLOCKS.get(address.type ?? "") ?? "Other";
    const block = [preferred, "Other"].find((each) => !used.has(each));
    if (block !== undefined) {
      used.add(block);
      // Outlook has no column for a second line of its own: it is the next line of the street.
      const [first, second, ...rest] = [address.street, address.extended]
        .flatMap((part) => part?.split("\n") ?? [])
        .filter((line) => line !== "");
      set(cells, `${block} Address`, address.formatted);
      set(cells, `${block} Street`, first);
      set(cells, `${block} Street 2`, second);
      set(cells, `${block} Street 3`, rest.join(", "));
      set(cells, `${block} Address PO Box`, address.po_box);
      set(cells, `${block} City`, address.city);
      set(cells, `${block} State`, address.region);
      set(cells, `${block} Postal Code`, address.postal_code);
      set(cells, `${block} Country`, address.country);
    }
  }
};

const putPeople = (cells: Cells, person: PersonDetails) => {
  const parts = person.name_parts;
  set(cells, "First Name", parts?.given);
  set(cells, "Middle Name", parts?.middle);
  set(cells, "Last Name", parts?.family);
  set(cells, "Title", parts?.prefix);
  set(cells, "Suffix", parts?.suffix);
  for (const { person: related, type } of person.relations) {
    const column = RELATION_COLUMNS.get(type ?? "");
    if (column !== undefined) {
      const before = cells.get(column);
      set(
        cells,
        column,
        before === undefined ? related : `${before}, ${related}`
      );
    }
  }
};

const outlookCells = (
  person: PersonDetails,
  groupNames: ReadonlyMap<string, string>
) => {
  const cells: Cells = new Map();
  putPeople(cells, person);
  const [work] = person.organizations;
  set(cells, "Company", work?.name);
  set(cells, "Job Title", work?.title);
  set(cells, "Department", work?.department);
  set(cells, "Web Page", person.websites[0]?.value);
  set(cells, "Birthday", firstDate(person));
  const anniversary = person.events.find(({ type }) => type === "anniversary");
  set(cells, "Anniversary", anniversary?.date);
  set(cells, "Notes", notesOf(person));
  for (const { value } of person.emails) {
    place(
      cells,
      ["E-mail Address", "E-mail 2 Address", "E-mail 3 Address"],
      value
    );
  }
  for (const { type, value } of person.phones) {
    const columns = PHONE_COLUMNS.get(type ?? "") ?? [];
    place(cells, [...columns, "Other Phone"], value);
  }
  putAddresses(cells, person);
  // Outlook separates categories with semicolons.
  set(cells, "Categories", labelNames(person.labels, groupNames).join(";"));
  return cells;
};

/** People as Outlook CSV. */
export const outlookCsvOf = (
  people: readonly PersonDetails[],
  groupNames: ReadonlyMap<string, string>
) =>
  csvOf([
    OUTLOOK_HEADER,
    ...people.map((person) => {
      const cells = outlookCells(person, groupNames);
      return OUTLOOK_HEADER.map((column) => cells.get(column) ?? "");
    }),
  ]);
