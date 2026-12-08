// CSV files read into contacts: Google CSV, current (First Name, E-mail 1 - Label) and older (Given
// Name, E-mail 1 - Type), and Outlook CSV, Google's 88 columns and Outlook.com's own. Headers match
// whatever their case, so one reading serves every flavour: no header means two things in them.
// Labels, Group Membership and Categories are not read: a label needs a group's resource name,
// which a file does not have.
import type { Draft, Imported, Kind } from "./shared.ts";
import { BOM, dayOf, emptyDraft, imported, typeOf } from "./shared.ts";

// One cell (RFC 4180): quoted, with "" for a quote and any comma or line break inside, or plain.
const CELL =
  /(?:"(?<quoted>(?:[^"]|"")*)"|(?<plain>[^,\r\n]*))(?<end>,|\r\n|\n|\r|$)/uy;

/** A CSV text's rows of cells, a byte order mark at the start left out. */
export const rowsOf = (text: string) => {
  const source = text.startsWith(BOM) ? text.slice(1) : text;
  const cell = new RegExp(CELL.source, "uy");
  const rows: string[][] = [];
  let row: string[] = [];
  while (cell.lastIndex < source.length) {
    const groups = cell.exec(source)?.groups;
    if (groups === undefined) {
      break;
    }
    const { end, plain, quoted } = groups;
    row.push(
      quoted === undefined ? (plain ?? "") : quoted.replaceAll('""', '"')
    );
    if (end !== ",") {
      rows.push(row);
      row = [];
    }
  }
  // A text ending in a comma still has its last, empty cell.
  if (row.length > 0) {
    rows.push([...row, ""]);
  }
  return rows;
};

/** Where a column's cells go: a group of cells that make one entry, and the part of it. */
interface Column {
  readonly group: string;
  readonly field: string;
  readonly label?: string;
}

const single = (
  headers: readonly string[],
  group: string,
  field: string,
  label?: string
) =>
  headers.map(
    (header) =>
      [
        header,
        label === undefined ? { field, group } : { field, group, label },
      ] as const
  );

const SINGLE: ReadonlyMap<string, Column> = new Map([
  ...single(["first name", "given name"], "person#", "given"),
  ...single(["middle name", "additional name"], "person#", "middle"),
  ...single(["last name", "family name"], "person#", "family"),
  // Outlook's Title is the name's prefix; a job's title is Job Title.
  ...single(["name prefix", "title"], "person#", "prefix"),
  ...single(["name suffix", "suffix"], "person#", "suffix"),
  ...single(
    ["phonetic first name", "given name yomi", "given yomi"],
    "person#",
    "phonetic_given"
  ),
  ...single(
    ["phonetic middle name", "additional name yomi"],
    "person#",
    "phonetic_middle"
  ),
  ...single(
    ["phonetic last name", "family name yomi", "surname yomi"],
    "person#",
    "phonetic_family"
  ),
  ...single(["name"], "person#", "full"),
  ...single(["nickname"], "person#", "nickname"),
  ...single(["file as"], "person#", "file_as"),
  ...single(["birthday"], "person#", "birthday"),
  ...single(["notes"], "person#", "notes"),
  ...single(["organization name", "company"], "org#", "name"),
  ...single(["organization title", "job title"], "org#", "title"),
  ...single(["organization department", "department"], "org#", "department"),
  ...single(["email address"], "email#o1", "value"),
  ...single(["email 2 address"], "email#o2", "value"),
  ...single(["email 3 address"], "email#o3", "value"),
  ...single(
    ["primary phone", "company main phone"],
    "phone#main",
    "value",
    "main"
  ),
  ...single(["home phone"], "phone#home", "value", "home"),
  ...single(["home phone 2"], "phone#home2", "value", "home"),
  ...single(["mobile phone"], "phone#mobile", "value", "mobile"),
  ...single(["pager"], "phone#pager", "value", "pager"),
  ...single(["home fax"], "phone#homefax", "value", "homeFax"),
  ...single(["business phone"], "phone#work", "value", "work"),
  ...single(["business phone 2"], "phone#work2", "value", "work"),
  ...single(["business fax"], "phone#workfax", "value", "workFax"),
  ...single(["other phone"], "phone#other", "value", "other"),
  ...single(["other fax"], "phone#otherfax", "value", "otherFax"),
  ...single(["assistant's phone"], "phone#assistant", "value", "Assistant"),
  ...single(["callback"], "phone#callback", "value", "Callback"),
  ...single(["car phone"], "phone#car", "value", "Car"),
  ...single(["isdn"], "phone#isdn", "value", "ISDN"),
  ...single(["radio phone"], "phone#radio", "value", "Radio"),
  ...single(["tty/tdd phone"], "phone#tty", "value", "TTY/TDD"),
  ...single(["telex"], "phone#telex", "value", "Telex"),
  ...single(["web page"], "website#o1", "value"),
  ...single(["personal web page"], "website#o2", "value", "homePage"),
  ...single(["anniversary"], "event#o", "value", "anniversary"),
  ...single(["spouse"], "relation#spouse", "value", "spouse"),
  ...single(["children"], "relation#child", "value", "child"),
  ...single(["manager's name"], "relation#manager", "value", "manager"),
  ...single(["assistant's name"], "relation#assistant", "value", "assistant"),
  ...single(["referred by"], "relation#referred", "value", "referredBy"),
  ...single(["imaddress"], "im#o", "value"),
  ...[1, 2, 3, 4].flatMap((n) =>
    single([`user ${n}`], `custom#user${n}`, "value", `User ${n}`)
  ),
]);

// Google's numbered columns: E-mail 1 - Value, Address 2 - Postal Code, Organization 1 - Name.
const NUMBERED =
  /^(?<kind>email|phone|address|website|event|relation|custom field|im|organization) (?<n>\d+) - (?<part>.+)$/u;

const KINDS: ReadonlyMap<string, string> = new Map([
  ["custom field", "custom"],
  ["organization", "org"],
]);

const PARTS: ReadonlyMap<string, string> = new Map([
  ["address", "formatted"],
  ["address po box", "pobox"],
  ["city", "city"],
  ["country", "country"],
  ["country/region", "country"],
  ["department", "department"],
  ["extended address", "extended"],
  ["formatted", "formatted"],
  ["label", "label"],
  ["name", "name"],
  ["po box", "pobox"],
  ["postal code", "postal_code"],
  ["region", "region"],
  ["service", "service"],
  ["state", "region"],
  ["street", "street"],
  ["street 2", "street2"],
  ["street 3", "street3"],
  ["title", "title"],
  ["type", "label"],
  ["value", "value"],
]);

// Outlook's address blocks: Home Street, Business City, Other Country/Region.
const BLOCK = /^(?<block>home|business|other) (?<part>.+)$/u;

const BLOCK_TYPES: ReadonlyMap<string, string> = new Map([
  ["business", "work"],
  ["home", "home"],
  ["other", "other"],
]);

const columnOf = (header: string): Column | undefined => {
  const key = header
    .trim()
    .toLowerCase()
    .replaceAll(/\s+/gu, " ")
    .replace(/^e-mail/u, "email");
  const known = SINGLE.get(key);
  if (known !== undefined) {
    return known;
  }
  const numbered = NUMBERED.exec(key)?.groups;
  if (numbered !== undefined) {
    const { kind = "", n = "", part = "" } = numbered;
    const field = PARTS.get(part);
    const group = `${KINDS.get(kind) ?? kind}#${n}`;
    return field === undefined ? undefined : { field, group };
  }
  const { block = "", part = "" } = BLOCK.exec(key)?.groups ?? {};
  const field = PARTS.get(part);
  const label = BLOCK_TYPES.get(block);
  return field === undefined || label === undefined
    ? undefined
    : { field, group: `address#${block}`, label };
};

type Fields = ReadonlyMap<string, string>;

/** Google's older CSV puts several values in one cell with " ::: " between them. */
const valuesOf = (text: string | undefined) =>
  (text ?? "").split(":::").map((value) => value.trim());

const labelled =
  (list: keyof Pick<Draft, "emails" | "phones" | "websites">, kind: Kind) =>
  (draft: Draft, fields: Fields) => {
    const type = typeOf(kind, fields.get("label"));
    for (const value of valuesOf(fields.get("value"))) {
      draft[list].push({ type, value });
    }
  };

const NAME_PARTS = [
  "given",
  "middle",
  "family",
  "prefix",
  "suffix",
  "phonetic_given",
  "phonetic_middle",
  "phonetic_family",
];

const readPerson = (draft: Draft, fields: Fields) => {
  for (const part of NAME_PARTS) {
    draft.name[part] = fields.get(part);
  }
  // Only a whole name (Google's older Name column): it becomes the given name, as Google's names
  // have no field for a whole name.
  const full = fields.get("full");
  if (NAME_PARTS.every((part) => !fields.has(part)) && full !== undefined) {
    draft.name.given = full;
  }
  draft.nicknames.push(...valuesOf(fields.get("nickname")));
  draft.file_as = fields.get("file_as");
  draft.birthday = dayOf(fields.get("birthday"));
  draft.notes.push(fields.get("notes") ?? "");
};

const readAddress = (draft: Draft, fields: Fields) => {
  const lines = ["street", "street2", "street3", "extended", "pobox"]
    .flatMap((part) => fields.get(part) ?? [])
    .join("\n");
  draft.addresses.push({
    city: fields.get("city"),
    country: fields.get("country"),
    postal_code: fields.get("postal_code"),
    region: fields.get("region"),
    street: lines === "" ? fields.get("formatted") : lines,
    type: typeOf("address", fields.get("label")),
  });
};

const READERS: ReadonlyMap<string, (draft: Draft, fields: Fields) => void> =
  new Map([
    ["address", readAddress],
    [
      "custom",
      (draft, fields) => {
        draft.custom_fields.push({
          key: fields.get("label") ?? "Custom field",
          value: fields.get("value") ?? "",
        });
      },
    ],
    ["email", labelled("emails", "email")],
    [
      "event",
      (draft, fields) => {
        const date = dayOf(fields.get("value"));
        if (date !== undefined) {
          draft.events.push({
            date,
            type: typeOf("event", fields.get("label")),
          });
        }
      },
    ],
    [
      "im",
      (draft, fields) => {
        draft.chat.push({
          protocol: typeOf("protocol", fields.get("service")),
          type: typeOf("chat", fields.get("label")),
          username: fields.get("value"),
        });
      },
    ],
    [
      "org",
      (draft, fields) => {
        draft.organizations.push({
          department: fields.get("department"),
          name: fields.get("name"),
          title: fields.get("title"),
        });
      },
    ],
    ["person", readPerson],
    ["phone", labelled("phones", "phone")],
    [
      "relation",
      (draft, fields) => {
        draft.relations.push({
          person: fields.get("value"),
          type: typeOf("relation", fields.get("label")),
        });
      },
    ],
    ["website", labelled("websites", "website")],
  ]);

const draftOf = (
  row: readonly string[],
  columns: readonly (Column | undefined)[]
) => {
  const groups = new Map<string, Map<string, string>>();
  for (const [index, cell] of row.entries()) {
    const column = columns[index];
    if (column !== undefined && cell.trim() !== "") {
      const fields =
        groups.get(column.group) ??
        new Map<string, string>(
          column.label === undefined ? [] : [["label", column.label]]
        );
      fields.set(column.field, cell);
      groups.set(column.group, fields);
    }
  }
  const draft = emptyDraft();
  for (const [group, fields] of groups) {
    READERS.get(group.slice(0, group.indexOf("#")))?.(draft, fields);
  }
  return draft;
};

/** Every row of a CSV file after its header, and the rows that hold no contact. */
export const importCsv = (text: string): Imported => {
  const [header = [], ...rows] = rowsOf(text);
  const columns = header.map(columnOf);
  return imported(
    rows.map((row) =>
      row.every((cell) => cell.trim() === "")
        ? "Empty row."
        : draftOf(row, columns)
    )
  );
};
