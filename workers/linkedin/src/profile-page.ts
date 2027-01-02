// What LinkedIn's profile pages say, on both pages it serves: the steps that read the top and a
// list, and what was found as the profile has it. Running them is profile.ts.
import { Schema } from "effect";
import type { Step } from "web-sessions/site";

import {
  detailsPath,
  ENTRY,
  idOf,
  ME,
  NEW_ENTRY,
  NEW_PROFILE,
  PROFILE,
} from "./pages.ts";
import type { Section } from "./shapes.ts";
import { appears, go } from "./steps.ts";

const Shown = Schema.NullOr(Schema.String);

/** An entry's lines as the page that has always been shows them, and as the new one does. */
const Entry = Schema.Struct({
  edit: Shown,
  first: Shown,
  new_first: Shown,
  new_second: Shown,
  new_third: Shown,
  second: Shown,
  third: Shown,
});
export const Entries = Schema.Array(Entry);
export const Grouped = Schema.Array(
  Schema.Struct({ edit: Shown, second: Shown, third: Shown, title: Shown })
);

/** Dates: a line that ends with a year, or has one before a dash. A place with a postcode has neither. */
const DATES = /(?:19|20)\d{2}(?:$|[^-–—]*(?:\s[-–—]\s|[–—]\d))/u;
export const datesIn = (...lines: readonly (string | null)[]) =>
  lines.find((line) => line !== null && DATES.test(line)) ?? null;

export interface Row {
  readonly id: string | null;
  readonly first: string | null;
  readonly second: string | null;
  readonly third: string | null;
}

export const rowOf = (entry: typeof Entry.Type): Row => {
  const id = idOf(entry.edit);
  return entry.first === null
    ? {
        first: entry.new_first,
        id,
        second: entry.new_second,
        third: datesIn(entry.new_third),
      }
    : {
        first: entry.first,
        id,
        second: entry.second,
        third: entry.third,
      };
};

export const Top = Schema.Struct({
  about: Shown,
  details: Shown,
  headline: Shown,
  link: Shown,
  name: Shown,
  new_about: Shown,
  new_about_more: Shown,
  new_headline: Shown,
  new_name: Shown,
  open: Shown,
  titles: Shown,
});

/** The profile's own address, off the top card. */
export const PROFILE_LINK = { attr: "href", css: PROFILE.link };

/** The top of the profile, read at `/in/me/`, with the profile's own address. */
export const readTop: Step[] = [
  go(ME),
  {
    as: "top",
    do: "read",
    fields: {
      link: PROFILE_LINK,
      about: { css: PROFILE.about },
      details: { css: PROFILE.openToWork.details },
      headline: { css: PROFILE.headline },
      name: { css: PROFILE.name },
      new_about: { css: NEW_PROFILE.about },
      new_about_more: { css: NEW_PROFILE.aboutMore },
      new_headline: { css: NEW_PROFILE.headline },
      new_name: { css: NEW_PROFILE.name },
      open: { attr: "data-view-name", css: PROFILE.openToWork.card },
      titles: { css: PROFILE.openToWork.titles },
    },
  },
];

const said = (text: string | null) =>
  text === null || text.trim() === "" ? undefined : text;

/** A long text without the words of the button that opens the rest of it. */
const longText = (text: string | null, more: string | null) => {
  const whole = said(text);
  const button = said(more);
  return button !== undefined && whole?.endsWith(button) === true
    ? said(whole.slice(0, -button.length).trim())
    : whole;
};

/**
 * What the top of the profile says, or nothing when it has no name. What was not found there is
 * named, never given as empty: LinkedIn draws cards late, and changes them.
 */
export const topOf = (top: typeof Top.Type) => {
  const oldName = said(top.name);
  const name = oldName ?? said(top.new_name);
  if (name === undefined) {
    return;
  }
  const about = said(top.about) ?? longText(top.new_about, top.new_about_more);
  const headline = said(top.headline) ?? said(top.new_headline);
  const isOpen = top.open !== null;
  return {
    isNew: oldName === undefined,
    not_read: [
      ...(about === undefined ? (["about"] as const) : []),
      ...(headline === undefined ? (["headline"] as const) : []),
      ...(isOpen ? [] : (["open_to_work"] as const)),
    ],
    shown: {
      name,
      ...(about !== undefined && { about }),
      ...(headline !== undefined && { headline }),
      ...(isOpen && {
        open_to_work: {
          details: top.details,
          open: true,
          titles: top.titles,
        },
      }),
    },
  };
};

export const GROUPED = "experience_grouped";

export const readList = (
  name: string,
  section: Section,
  ms: number
): Step[] => {
  const fresh = NEW_ENTRY.item[section];
  const item = fresh === undefined ? ENTRY.item : `${ENTRY.item}, ${fresh}`;
  const edit = { attr: "href", css: ENTRY.edit };
  const grouped = section === "experience";
  return [
    go(detailsPath(name, section)),
    appears(
      [item, ...(grouped ? [NEW_ENTRY.grouped] : []), ENTRY.empty].join(", "),
      ms
    ),
    {
      as: section,
      do: "read",
      each: item,
      fields: {
        edit,
        first: { css: ENTRY.lines.first },
        new_first: { css: NEW_ENTRY.lines.first },
        new_second: { css: NEW_ENTRY.lines.second },
        new_third: { css: NEW_ENTRY.lines.third },
        second: { css: ENTRY.lines.second },
        third: { css: ENTRY.lines.third },
      },
    },
    ...(grouped
      ? [
          {
            as: GROUPED,
            do: "read" as const,
            each: NEW_ENTRY.grouped,
            fields: {
              edit,
              second: { css: NEW_ENTRY.rest[0] },
              third: { css: NEW_ENTRY.rest[1] },
              title: { css: NEW_ENTRY.lines.first },
            },
          },
        ]
      : []),
  ];
};
