/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Protected ranges: who may edit some cells of a spreadsheet. Changing one gives or takes a right, so
// each change waits for the person, who reads who may edit now and who may then.
import { Schema } from "effect";
import { Email } from "google-drive/contracts";
import { asking } from "google-suite/asking";
import { between, clearest } from "google-suite/words";
import {
  address,
  approvalLine,
  cutName,
  exact,
  joined,
  line,
  nothing,
} from "person-approval/line";
import type { Said } from "person-approval/line";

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

/** Who is named, each once. */
const named = ({ domain_can_edit, groups, users }: Protection) =>
  new Map([
    ...users.map((user) => [user, address(user)] as const),
    ...groups.map(
      (group) =>
        [`the group ${group}`, line`the group ${address(group)}`] as const
    ),
    ...(domain_can_edit
      ? [["everyone", line`everyone in the organisation`] as const]
      : []),
  ]);

const whoMay = (protection: Protection) => {
  if (protection.warning_only) {
    return line`whoever can edit the file, after a warning`;
  }
  const people = named(protection);
  return people.size === 0
    ? line`nobody Google names`
    : line`only ${joined([...people.values()])}`;
};

/** What a change does: each person once, who is named from now on, who no longer is and who still is. */
const changes = (now: Protection, after: Protection, dropped: Said) => {
  if (now.warning_only || after.warning_only) {
    return line`${whoMay(now)} now, ${whoMay(after)} then`;
  }
  const had = named(now);
  const have = named(after);
  const those = (people: typeof had, isInBoth: boolean, how: Said) => {
    const words = [...people].flatMap(([who, said]) =>
      (had.has(who) && have.has(who)) === isInBoth ? [said] : []
    );
    return words.length === 0 ? [] : [line`${joined(words)} ${how}`];
  };
  return between(
    [
      ...those(have, false, line`from now on`),
      ...those(had, false, dropped),
      ...those(have, true, line`still`),
    ],
    line`; `
  );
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
    among: line`of the people who can edit the file, `,
    cells: line`of the tab`,
    dropped: line`NO LONGER NAMED`,
    sheet: line`in the Google Sheet`,
    kept: line`; an owner of the file always may, and Google may keep this account's right`,
    which: line`which of the people who can edit the file`,
  },
  {
    among: line`of the file's editors, `,
    cells: line`of the tab`,
    dropped: line`NO LONGER NAMED`,
    sheet: line`in the Google Sheet`,
    kept: line`; an owner always may, this account maybe`,
    which: line`which of the file's editors`,
  },
  {
    among: line`of its editors, `,
    cells: line`of`,
    dropped: line`NOT NAMED`,
    kept: line`; an owner always may, this account maybe`,
    sheet: line`in Sheet`,
    which: line`which editors`,
  },
];

/** What a protection is described as then, and what no longer, where that changes. */
const recalled = (now: Protection, after: Protection) => {
  if (now.description === after.description) {
    return nothing;
  }
  const was = line`no longer ${after.description === null ? line`described as ` : nothing}${cutName(now.description ?? "")}`;
  if (after.description === null) {
    return line`; ${was}`;
  }
  return line`; described as ${cutName(after.description)}${now.description === null ? nothing : line`, ${was}`}`;
};

const labelled = (description: string | null) =>
  description === null ? nothing : line` as ${cutName(description)}`;

export const {
  contract: changeProtection,
  describe: describeChangeProtection,
} = asking({
  title: "Change who may edit a range",
  description:
    "Changes who may edit some cells of a spreadsheet: protects a range (after alone), changes a protected range (protected_range_id, now and after) or takes its protection off (protected_range_id and now). now is the protected range as google-sheets::spreadsheets::structure lists it. A protected tab that leaves some cells open is refused: a person changes that one in Google Sheets.",
  error: Failure,
  id: "google-sheets::protected-ranges::change",
  input: Schema.Struct({
    account,
    now: Schema.optionalKey(
      Protection.annotate({
        description:
          "Who may edit it now, for the person approving the call. Otherwise than Google has it, the call is refused.",
      })
    ),
    protected_range_id: Schema.optionalKey(Int32Id),
    range: GridRange,
    spreadsheet_id: edited_spreadsheet_id,
    spreadsheet_title,
    tab_title: Schema.NonEmptyString.annotate({
      description:
        "The title of the range's tab as google-sheets::spreadsheets::get gives it, for the person approving the call. Another one is refused.",
    }),
    after: Schema.optionalKey(
      Protection.annotate({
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
        input.after.warning_only === (named(input.after).size === 0) ||
        "after names who may edit, or is warning_only, and not both"
      );
    })
  ),
  line: (input) =>
    clearest(
      WORDS.map((words) => {
        const { after, now } = input;
        const cells = line`${cellsOf(input.range)} ${words.cells} ${exact(input.tab_title)} ${words.sheet} ${exact(input.spreadsheet_title)}`;
        if (after === undefined) {
          return approvalLine(
            now === undefined
              ? nothing
              : line`Let everyone who can edit the file edit ${cells}, protected${labelled(now.description)}: ${whoMay(now)} may now`,
            { account: input.account }
          );
        }
        const kept = after.warning_only ? nothing : words.kept;
        if (now === undefined) {
          return approvalLine(
            line`Protect ${cells}${labelled(after.description)}: ${after.warning_only ? nothing : words.among}${whoMay(after)} may edit it then${kept}`,
            { account: input.account }
          );
        }
        return approvalLine(
          line`Change ${words.which} may edit ${cells}: ${changes(now, after, words.dropped)}${kept}${recalled(now, after)}`,
          { account: input.account }
        );
      })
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
