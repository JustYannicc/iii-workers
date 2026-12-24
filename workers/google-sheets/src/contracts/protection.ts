/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Protected ranges: who may edit some cells of a spreadsheet. Changing one gives or takes a right, so
// each change waits for the person, who reads who may edit now and who may then.
import { Schema } from "effect";
import { Email } from "google-drive/contracts";
import { asking, closed } from "google-suite/asking";
import { fitted, isShown, quoted, whole } from "google-suite/words";

import { cellsOf } from "../cells.ts";
import {
  account,
  edited_spreadsheet_id,
  Failure,
  GridRange,
  Int32Id,
  spreadsheet_title,
} from "./shared.ts";

/** Who may edit the cells of a protected range. */
const Protection = Schema.Struct({
  description: Schema.NullOr(Schema.String),
  domain_can_edit: Schema.Boolean.annotate({
    description:
      "Everyone in the spreadsheet's Workspace organisation who can edit it.",
  }),
  groups: Schema.Array(Email),
  users: Schema.Array(Email),
  warning_only: Schema.Boolean.annotate({
    description:
      "Everyone who can edit the spreadsheet may edit the cells, once they confirmed a warning. No users, groups or domain then.",
  }),
});
type Protection = typeof Protection.Type;

const named = ({ domain_can_edit, groups, users }: Protection) => [
  ...users.map(whole),
  ...groups.map((group) => `the group ${whole(group)}`),
  ...(domain_can_edit ? ["everyone in the organisation"] : []),
];

const whoMay = (protection: Protection) => {
  if (protection.warning_only) {
    return "whoever can edit the file, after a warning";
  }
  const people = named(protection);
  return people.length === 0
    ? "nobody Google names"
    : `only ${people.join(", ")}`;
};

const said = (people: readonly string[], how: string) =>
  people.length === 0 ? [] : [`${people.join(", ")} ${how}`];

/** What a change does: each person once, who is named from now on, who no longer is and who still is. */
const changes = (now: Protection, after: Protection, dropped: string) => {
  if (now.warning_only || after.warning_only) {
    return `${whoMay(now)} now, ${whoMay(after)} then`;
  }
  const had = named(now);
  const have = named(after);
  return [
    ...said(
      have.filter((person) => !had.includes(person)),
      "from now on"
    ),
    ...said(
      had.filter((person) => !have.includes(person)),
      dropped
    ),
    ...said(
      have.filter((person) => had.includes(person)),
      "still"
    ),
  ].join("; ");
};

/**
 * Ways to say a protection, the clearest first: the next one when the names leave no room for it. It
 * names people among those who can edit the file, and lets in nobody else. An owner keeps the right,
 * named or not; a file in a shared drive has none. Of the account itself,
 * Google's page for Apps Script says that it cannot be taken out, and the one for this API says nothing.
 * https://support.google.com/docs/answer/1218656
 * https://developers.google.com/apps-script/reference/spreadsheet/protection
 */
const WORDS = [
  {
    among: "of the people who can edit the file, ",
    cells: "of the tab",
    dropped: "NO LONGER NAMED",
    sheet: "in the Google Sheet",
    kept: "; an owner of the file always may, and Google may keep this account's right",
    which: "which of the people who can edit the file",
  },
  {
    among: "of the file's editors, ",
    cells: "of the tab",
    dropped: "NO LONGER NAMED",
    sheet: "in the Google Sheet",
    kept: "; an owner always may, this account maybe",
    which: "which of the file's editors",
  },
  {
    among: "of its editors, ",
    cells: "of",
    dropped: "NOT NAMED",
    kept: "; an owner always may, this account maybe",
    sheet: "in the Sheet",
    which: "which editors",
  },
] as const;

const clearest = (says: (words: (typeof WORDS)[number]) => string) => {
  const lines = WORDS.map(says);
  return lines.find(isShown) ?? lines.at(-1) ?? "";
};

/** What a protection is described as then, and what no longer, where that changes. */
const recalled = (now: Protection, after: Protection, most: number) => {
  if (now.description === after.description) {
    return "";
  }
  const was = `no longer ${after.description === null ? "described as " : ""}${quoted(now.description ?? "", most)}`;
  if (after.description === null) {
    return `; ${was}`;
  }
  return `; described as ${quoted(after.description, most)}${now.description === null ? "" : `, ${was}`}`;
};

const labelled = (description: string | null, most: number) =>
  description === null ? "" : ` as ${quoted(description, most)}`;

export const {
  contract: changeProtection,
  describe: describeChangeProtection,
} = asking({
  description:
    "Changes who may edit some cells of a spreadsheet: protects a range (after alone), changes a protected range (protected_range_id, now and after) or takes its protection off (protected_range_id and now). now is the protected range as google-sheets::spreadsheets::structure lists it. A protected tab that leaves some cells open is refused: a person changes that one in Google Sheets.",
  error: Failure,
  id: "google-sheets::protected-ranges::change",
  input: Schema.Struct({
    account,
    now: Schema.optionalKey(
      closed(Protection).annotate({
        description:
          "Who may edit it now, for the person approving the call. Otherwise than Google has it, the call is refused.",
      })
    ),
    protected_range_id: Schema.optionalKey(Int32Id),
    range: closed(GridRange),
    spreadsheet_id: edited_spreadsheet_id,
    spreadsheet_title,
    tab_title: Schema.NonEmptyString.annotate({
      description:
        "The title of the range's tab as google-sheets::spreadsheets::get gives it, for the person approving the call. Another one is refused.",
    }),
    after: Schema.optionalKey(
      closed(Protection).annotate({
        description:
          "Who may edit it once this is done, all of them, among those who can edit the file: it gives nobody else access. An owner of the file always may, named or not, and Google may keep this account's right.",
      })
    ),
  }).check(
    Schema.makeFilter((input) => {
      if (
        (input.protected_range_id === undefined) !==
        (input.now === undefined)
      ) {
        return "protected_range_id and now go together: they name a range that is protected already";
      }
      if (input.after === undefined) {
        return (
          input.now !== undefined ||
          "give after to protect a range, or protected_range_id and now to take its protection off"
        );
      }
      return (
        input.after.warning_only === (named(input.after).length === 0) ||
        "after names who may edit, or is warning_only, and not both"
      );
    })
  ),
  line: (input) =>
    clearest((words) =>
      fitted((most) => {
        const { after, now } = input;
        const cells = `${cellsOf(input.range)} ${words.cells} ${whole(input.tab_title)} ${words.sheet} ${whole(input.spreadsheet_title)}`;
        if (after === undefined) {
          return now === undefined
            ? ""
            : `Let everyone who can edit the file edit ${cells}, protected${labelled(now.description, most)}: ${whoMay(now)} may now`;
        }
        const kept = after.warning_only ? "" : words.kept;
        if (now === undefined) {
          return `Protect ${cells}${labelled(after.description, most)}: ${after.warning_only ? "" : words.among}${whoMay(after)} may edit it then${kept}`;
        }
        return `Change ${words.which} may edit ${cells}: ${changes(now, after, words.dropped)}${kept}${recalled(now, after, most)}`;
      }, input.account)
    ),
  output: Schema.Struct({
    now: Schema.NullOr(
      Schema.Struct({
        ...Protection.fields,
        groups: Schema.Array(Schema.String),
        users: Schema.Array(Schema.String),
      })
    ).annotate({
      description:
        "Who may edit it as Google has it after the change; null once the protection is off, or where Google does not say.",
    }),
    protected_range_id: Schema.Int,
  }),
});
