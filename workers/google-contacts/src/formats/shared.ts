// What vCard and CSV share: Google's own types for each kind of entry, dates in the forms files
// write them, and an entry read from a file checked into the fields a write accepts.
import { Predicate, Result, Schema } from "effect";
import { given } from "signalbox-connect/service";

import { ContactFields } from "../contracts/person.ts";

// Google's built-in types; any other text is a custom label, which Google keeps as typed.
// https://developers.google.com/people/api/rest/v1/people#phonenumber (and its sibling fields)
export const TYPES = {
  address: ["home", "work", "other"],
  chat: ["home", "work", "other"],
  email: ["home", "work", "other"],
  event: ["anniversary", "other"],
  phone: [
    "home",
    "work",
    "mobile",
    "homeFax",
    "workFax",
    "otherFax",
    "pager",
    "workMobile",
    "workPager",
    "main",
    "googleVoice",
    "other",
  ],
  protocol: [
    "aim",
    "msn",
    "yahoo",
    "skype",
    "qq",
    "googleTalk",
    "icq",
    "jabber",
    "netMeeting",
  ],
  relation: [
    "spouse",
    "child",
    "mother",
    "father",
    "parent",
    "brother",
    "sister",
    "friend",
    "relative",
    "domesticPartner",
    "manager",
    "assistant",
    "referredBy",
    "partner",
  ],
  sip: ["home", "work", "mobile", "other"],
  website: [
    "homePage",
    "home",
    "work",
    "blog",
    "profile",
    "ftp",
    "appInstallPage",
    "reservations",
    "other",
  ],
} as const;
export type Kind = keyof typeof TYPES;

/** The byte order mark some programs write at a file's start. */
export const BOM = String.fromCodePoint(0xfe_ff);

const squash = (text: string) => text.toLowerCase().replaceAll(/[\s_-]/gu, "");

/** Whether a type is one of Google's built-in ones for this kind of entry. */
export const isKnown = (kind: Kind, type: string) =>
  TYPES[kind].some((each: string) => each === type);

// Apple's built-in labels, which Google's vCard export writes too: _$!<Anniversary>!$_.
const APPLE_LABEL = /^_\$!<(?<inner>.*)>!\$_$/u;

/**
 * Google's type for a label as a file writes it ("Work Fax", "* Home", "_$!<HomePage>!$_"), the
 * label itself when it is a custom one, undefined when blank.
 */
export const typeOf = (
  kind: Kind,
  label: string | undefined
): string | undefined => {
  // Google's older CSV marks the primary entry with "* ".
  const bare = (label ?? "").trim().replace(/^\*\s*/u, "");
  const inner = (APPLE_LABEL.exec(bare)?.groups?.inner ?? bare).trim();
  if (inner === "") {
    return undefined;
  }
  const known: readonly string[] = TYPES[kind];
  return known.find((each) => squash(each) === squash(inner)) ?? inner;
};

const capitalized = (text: string) =>
  `${text.slice(0, 1).toUpperCase()}${text.slice(1)}`;

/** A built-in type as Google Contacts shows it ("workFax" is "Work Fax"); a custom label as is. */
export const shownType = (kind: Kind, type: string) =>
  isKnown(kind, type)
    ? capitalized(
        type.replaceAll(/(?<lower>[a-z])(?<upper>[A-Z])/gu, "$<lower> $<upper>")
      )
    : type;

/** A built-in type as Apple and Google write it in a vCard's X-ABLabel; a custom label as is. */
export const appleLabel = (kind: Kind, type: string) =>
  isKnown(kind, type) ? `_$!<${capitalized(type)}>!$_` : type;

/**
 * The labels a file names, skipping contactGroups/myContacts: every saved contact is in it, and
 * Google's import puts every imported contact there again, so naming it adds nothing.
 */
export const labelNames = (
  labels: readonly string[],
  groupNames: ReadonlyMap<string, string>
) =>
  labels
    .filter((name) => name !== "contactGroups/myContacts")
    .map(
      (name) => groupNames.get(name) ?? name.replace(/^contactGroups\//u, "")
    );

export interface Day {
  readonly day: number;
  readonly month: number;
  readonly year?: number;
}

// Dates as files write them: 1815-12-10 and 18151210, --12-10 and --1210 without a year (Google's
// own vCard writes that one), and 12/10/1815 as Outlook does.
const DATES = [
  /^(?<year>\d{4})-?(?<month>\d{2})-?(?<day>\d{2})(?:T.*)?$/u,
  /^--(?<month>\d{2})-?(?<day>\d{2})$/u,
  /^(?<month>\d{1,2})\/(?<day>\d{1,2})\/(?<year>\d{4})$/u,
];

const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

const isLeap = (year: number) =>
  year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);

const dayChecked = (
  month: number,
  day: number,
  year: number | undefined
): Day | undefined => {
  const longest =
    month === 2 && year !== undefined && !isLeap(year)
      ? 28
      : (DAYS_IN_MONTH[month - 1] ?? 0);
  if (day < 1 || day > longest || (year !== undefined && year < 1)) {
    return undefined;
  }
  return year === undefined ? { day, month } : { day, month, year };
};

/** A date a file wrote, when it is a real day of the year; undefined for anything else. */
export const dayOf = (text: string | undefined): Day | undefined => {
  const trimmed = (text ?? "").trim();
  for (const pattern of DATES) {
    const groups = pattern.exec(trimmed)?.groups;
    if (groups !== undefined) {
      const { day, month, year } = groups;
      return dayChecked(
        Number(month),
        Number(day),
        year === undefined ? undefined : Number(year)
      );
    }
  }
  return undefined;
};

type Entry = Record<string, string | undefined>;

/** One contact as a file gave it, before it is checked. */
export interface Draft {
  readonly addresses: Entry[];
  birthday: Day | undefined;
  readonly chat: Entry[];
  readonly custom_fields: Entry[];
  readonly emails: Entry[];
  readonly events: { readonly date: Day; readonly type: string | undefined }[];
  file_as: string | undefined;
  readonly internet_calls: Entry[];
  readonly name: Entry;
  readonly nicknames: string[];
  readonly notes: string[];
  readonly organizations: Entry[];
  readonly phones: Entry[];
  readonly relations: Entry[];
  readonly websites: Entry[];
}

export const emptyDraft = (): Draft => ({
  addresses: [],
  birthday: undefined,
  chat: [],
  custom_fields: [],
  emails: [],
  events: [],
  file_as: undefined,
  internet_calls: [],
  name: {},
  nicknames: [],
  notes: [],
  organizations: [],
  phones: [],
  relations: [],
  websites: [],
});

const blank = (text: string | undefined) => {
  const trimmed = text?.trim();
  return trimmed === "" ? undefined : trimmed;
};

// Blank parts are left out: the schema refuses an empty email, and an empty city says nothing.
const cleaned = (entry: Entry) =>
  given(
    Object.fromEntries(
      Object.entries(entry).map(([key, value]) => [key, blank(value)])
    )
  );

const having =
  (...keys: readonly string[]) =>
  (entry: Readonly<Record<string, unknown>>) =>
    keys.some((key) => Predicate.isString(entry[key]));

const some = <A>(list: readonly A[]) => (list.length === 0 ? undefined : list);

const kept = (entries: readonly Entry[], ...keys: readonly string[]) =>
  some(entries.map(cleaned).filter(having(...keys)));

const decode = Schema.decodeUnknownResult(ContactFields);

/** The fields a write accepts, or why the entry holds no contact. */
export const finish = (draft: Draft): ContactFields | string => {
  const name = cleaned(draft.name);
  const emails = kept(draft.emails, "value");
  const phones = kept(draft.phones, "value");
  const hasName = Object.keys(name).length > 0;
  if (!hasName && emails === undefined && phones === undefined) {
    return "No name, email or phone.";
  }
  const notes = draft.notes.filter((each) => each.trim() !== "");
  const result = decode(
    given({
      addresses: kept(
        draft.addresses,
        "street",
        "city",
        "region",
        "postal_code",
        "country"
      ),
      birthday: draft.birthday,
      chat: kept(draft.chat, "username"),
      custom_fields: kept(draft.custom_fields, "key"),
      emails,
      events: some(
        draft.events.map(({ date, type }) => given({ date, type: blank(type) }))
      ),
      file_as: blank(draft.file_as),
      internet_calls: kept(draft.internet_calls, "value"),
      name: hasName ? name : undefined,
      nicknames: some(draft.nicknames.flatMap((each) => blank(each) ?? [])),
      notes: notes.length === 0 ? undefined : notes.join("\n\n"),
      organizations: kept(draft.organizations, "name", "title", "department"),
      phones,
      relations: kept(draft.relations, "person"),
      websites: kept(draft.websites, "value"),
    })
  );
  return Result.isSuccess(result) ? result.success : result.failure.message;
};

export interface Imported {
  readonly contacts: ContactFields[];
  readonly skipped: { index: number; reason: string }[];
}

/** Each entry of a file checked: the contacts it holds, and the entries that hold none. */
export const imported = (entries: readonly (Draft | string)[]): Imported => {
  const contacts: ContactFields[] = [];
  const skipped: { index: number; reason: string }[] = [];
  for (const [index, entry] of entries.entries()) {
    const result = Predicate.isString(entry) ? entry : finish(entry);
    if (Predicate.isString(result)) {
      skipped.push({ index, reason: result });
    } else {
      contacts.push(result);
    }
  }
  return { contacts, skipped };
};
