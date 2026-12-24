// Google's own types for each kind of entry (phone, email, relation…), and how files write them:
// as Google Contacts shows them in CSV, as Apple's labels in a vCard, read back from either.
import { Predicate } from "effect";

import type { PersonDetails } from "../contracts/person.ts";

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

/** Nicknames without the type or the mark some have, for which files have no place. */
export const nicknamesOf = ({ nicknames }: Pick<PersonDetails, "nicknames">) =>
  nicknames.map((each) => (Predicate.isString(each) ? each : each.value));
