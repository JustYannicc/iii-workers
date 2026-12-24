// CSV files read into contacts: Google CSV, current (First Name, E-mail 1 - Label) and older (Given
// Name, E-mail 1 - Type), and Outlook CSV, Google's 88 columns and Outlook.com's own. Headers match
// whatever their case, so one reading serves every flavour: no header means two things in them.
// Labels, Group Membership and Categories are not read: a label needs a group's resource name,
// which a file does not have.
import type { Column } from "./csv-columns.ts";
import { columnOf } from "./csv-columns.ts";
import type { Draft, Imported } from "./shared.ts";
import { BOM, dayOf, emptyDraft, imported } from "./shared.ts";
import type { Kind } from "./types.ts";
import { typeOf } from "./types.ts";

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

type Fields = ReadonlyMap<string, string>;

/** Google's older CSV puts several values in one cell with " ::: " between them. */
// Only " ::: " with its spaces separates, so a value holding ":::" itself stays whole.
const valuesOf = (text: string | undefined) =>
  (text ?? "").split(" ::: ").map((value) => value.trim());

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
  draft.birthday = dayOf(fields.get("birthday"));
  draft.notes.push(fields.get("notes") ?? "");
};

const readAddress = (draft: Draft, fields: Fields) => {
  const [extended, po_box] = [fields.get("extended"), fields.get("pobox")];
  const lines = ["street", "street2", "street3"]
    .flatMap((part) => fields.get(part) ?? [])
    .join("\n");
  draft.addresses.push({
    city: fields.get("city"),
    country: fields.get("country"),
    extended,
    po_box,
    postal_code: fields.get("postal_code"),
    region: fields.get("region"),
    street:
      `${lines}${extended ?? ""}${po_box ?? ""}` === ""
        ? fields.get("formatted")
        : lines,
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
