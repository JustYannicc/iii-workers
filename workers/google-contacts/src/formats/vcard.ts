// Contacts written as vCard 3.0 (RFC 2426, https://www.rfc-editor.org/rfc/rfc2426), the way
// Google Contacts' Export writes them. A type the TYPE parameter cannot say (a custom label,
// "other", an event's or a relation's type) goes on an item group's X-ABLabel, as Google and
// Apple write it: an item1.X-ABDATE with item1.X-ABLabel:_$!<Anniversary>!$_.
// Google writes X-ABDATE, X-ABRELATEDNAMES, X-ABLabel and X-PHONETIC-*-NAME; chat goes in Apple's
// X-AIM, X-JABBER and the like, SIP addresses in Android's X-SIP, and custom fields, which have no
// common property, in X-CUSTOM-FIELD with the field's name on X-ABLabel.
import type { PersonDetails } from "../contracts/person.ts";
import type { Kind } from "./shared.ts";
import { appleLabel, labelNames } from "./shared.ts";

const CRLF = "\r\n";

/** Text escaped for a vCard value: backslash, comma, semicolon and line breaks. */
export const escaped = (text: string) =>
  text
    .replaceAll("\\", "\\\\")
    .replaceAll(",", "\\,")
    .replaceAll(";", "\\;")
    .replaceAll(/\r\n|\r|\n/gu, "\\n");

const MOST_OCTETS = 75;

/** A line folded so no physical line passes 75 octets, never inside a character. */
export const folded = (line: string): string => {
  if (Buffer.byteLength(line) <= MOST_OCTETS) {
    return line;
  }
  const parts: string[] = [];
  let current = "";
  let size = 0;
  for (const char of line) {
    const octets = Buffer.byteLength(char);
    // A continuation line starts with the space folding adds.
    const room = parts.length === 0 ? MOST_OCTETS : MOST_OCTETS - 1;
    if (size + octets > room) {
      parts.push(current);
      current = "";
      size = 0;
    }
    current += char;
    size += octets;
  }
  parts.push(current);
  return parts.join(`${CRLF} `);
};

// What the TYPE parameter says for each of Google's types; types not here are labelled instead.
export const VCARD_TYPES: ReadonlyMap<
  Kind,
  ReadonlyMap<string, readonly string[]>
> = new Map([
  [
    "address",
    new Map([
      ["home", ["HOME"]],
      ["work", ["WORK"]],
    ]),
  ],
  [
    "chat",
    new Map([
      ["home", ["HOME"]],
      ["work", ["WORK"]],
    ]),
  ],
  [
    "email",
    new Map([
      ["home", ["HOME"]],
      ["work", ["WORK"]],
    ]),
  ],
  [
    "phone",
    new Map([
      ["home", ["HOME"]],
      ["work", ["WORK"]],
      ["mobile", ["CELL"]],
      ["homeFax", ["HOME", "FAX"]],
      ["workFax", ["WORK", "FAX"]],
      ["otherFax", ["FAX"]],
      ["pager", ["PAGER"]],
      ["workMobile", ["WORK", "CELL"]],
      ["workPager", ["WORK", "PAGER"]],
      ["main", ["MAIN"]],
    ]),
  ],
  [
    "sip",
    new Map([
      ["home", ["HOME"]],
      ["work", ["WORK"]],
      ["mobile", ["CELL"]],
    ]),
  ],
  [
    "website",
    new Map([
      ["home", ["HOME"]],
      ["work", ["WORK"]],
    ]),
  ],
]);

// Chat services with a property of their own, as Apple's and Google's vCards write them.
export const CHAT_PROPERTIES: ReadonlyMap<string, string> = new Map([
  ["aim", "X-AIM"],
  ["googleTalk", "X-GOOGLE-TALK"],
  ["icq", "X-ICQ"],
  ["jabber", "X-JABBER"],
  ["msn", "X-MSN"],
  ["qq", "X-QQ"],
  ["skype", "X-SKYPE"],
  ["yahoo", "X-YAHOO"],
]);

interface Card {
  readonly lines: string[];
  item: number;
}

const put = (
  card: Card,
  name: string,
  value: string,
  params: readonly string[] = []
) => {
  card.lines.push([name, ...params].join(";").concat(":", value));
};

const putLabelled = (
  card: Card,
  name: string,
  value: string,
  label: string | null,
  params: readonly string[] = []
) => {
  if (label === null) {
    put(card, name, value, params);
    return;
  }
  card.item += 1;
  put(card, `item${card.item}.${name}`, value, params);
  put(card, `item${card.item}.X-ABLabel`, escaped(label));
};

const putTyped = (
  card: Card,
  property: { readonly name: string; readonly kind: Kind },
  value: string,
  type: string | null,
  params: readonly string[] = []
) => {
  const types = type === null ? [] : VCARD_TYPES.get(property.kind)?.get(type);
  if (types === undefined) {
    const label = type === null ? null : appleLabel(property.kind, type);
    putLabelled(card, property.name, value, label, params);
    return;
  }
  const typeParams = types.length === 0 ? [] : [`TYPE=${types.join(",")}`];
  put(card, property.name, value, [...params, ...typeParams]);
};

const present = (parts: readonly (string | null | undefined)[]) =>
  parts.filter((part) => part !== null && part !== undefined && part !== "");

const shownName = (person: PersonDetails) => {
  const parts = person.name_parts;
  return (
    person.name ??
    (present([
      parts?.prefix,
      parts?.given,
      parts?.middle,
      parts?.family,
      parts?.suffix,
    ]).join(" ") ||
      (person.organizations[0]?.name ?? person.emails[0]?.value ?? ""))
  );
};

const putName = (card: Card, person: PersonDetails) => {
  const parts = person.name_parts;
  put(card, "FN", escaped(shownName(person)));
  const structured = [
    parts?.family,
    parts?.given,
    parts?.middle,
    parts?.prefix,
    parts?.suffix,
  ];
  put(card, "N", structured.map((part) => escaped(part ?? "")).join(";"));
  if (person.nicknames.length > 0) {
    put(card, "NICKNAME", person.nicknames.map(escaped).join(","));
  }
  const phonetic = [
    ["X-PHONETIC-FIRST-NAME", parts?.phonetic_given],
    ["X-PHONETIC-MIDDLE-NAME", parts?.phonetic_middle],
    ["X-PHONETIC-LAST-NAME", parts?.phonetic_family],
  ] as const;
  for (const [name, value] of phonetic) {
    if (value !== null && value !== undefined) {
      put(card, name, escaped(value));
    }
  }
  if (person.file_as !== null) {
    put(card, "SORT-STRING", escaped(person.file_as));
  }
};

// With more than one, each ORG and its TITLE share an item group so they stay together.
const putWork = (card: Card, person: PersonDetails) => {
  const grouped = person.organizations.length > 1;
  for (const { department, name, title } of person.organizations) {
    card.item += grouped ? 1 : 0;
    const group = grouped ? `item${card.item}.` : "";
    if (name !== null || department !== null) {
      const units = department === null ? [] : [escaped(department)];
      put(card, `${group}ORG`, [escaped(name ?? ""), ...units].join(";"));
    }
    if (title !== null) {
      put(card, `${group}TITLE`, escaped(title));
    }
  }
};

const putReach = (card: Card, person: PersonDetails) => {
  for (const { type, value } of person.emails) {
    const email = { kind: "email", name: "EMAIL" } as const;
    putTyped(card, email, escaped(value), type, ["TYPE=INTERNET"]);
  }
  for (const { type, value } of person.phones) {
    putTyped(card, { kind: "phone", name: "TEL" }, escaped(value), type);
  }
  for (const address of person.addresses) {
    // Post office box and extended address are not kept apart by Google's API answer.
    const street =
      address.street ?? (address.city === null ? address.formatted : null);
    const parts = [
      "",
      "",
      street,
      address.city,
      address.region,
      address.postal_code,
      address.country,
    ];
    const value = parts.map((part) => escaped(part ?? "")).join(";");
    putTyped(card, { kind: "address", name: "ADR" }, value, address.type);
  }
  for (const { type, value } of person.websites) {
    putTyped(card, { kind: "website", name: "URL" }, escaped(value), type);
  }
};

const putDates = (card: Card, person: PersonDetails) => {
  const birthday = person.birthdays.find(({ date }) => date !== null)?.date;
  if (birthday !== undefined && birthday !== null) {
    put(card, "BDAY", birthday);
  }
  for (const { date, type } of person.events) {
    if (date !== null) {
      putTyped(card, { kind: "event", name: "X-ABDATE" }, date, type);
    }
  }
};

const putOthers = (card: Card, person: PersonDetails) => {
  for (const { person: related, type } of person.relations) {
    const relation = { kind: "relation", name: "X-ABRELATEDNAMES" } as const;
    putTyped(card, relation, escaped(related), type);
  }
  for (const { protocol, type, username } of person.chat) {
    const own = protocol === null ? undefined : CHAT_PROPERTIES.get(protocol);
    const service =
      protocol === null || own !== undefined
        ? []
        : [`X-SERVICE-TYPE=${protocol}`];
    const chat = { kind: "chat", name: own ?? "IMPP" } as const;
    putTyped(card, chat, escaped(username), type, service);
  }
  for (const { type, value } of person.internet_calls) {
    putTyped(card, { kind: "sip", name: "X-SIP" }, escaped(value), type);
  }
  for (const { key, value } of person.custom_fields) {
    putLabelled(card, "X-CUSTOM-FIELD", escaped(value), key);
  }
};

const putAbout = (
  card: Card,
  person: PersonDetails,
  groupNames: ReadonlyMap<string, string>
) => {
  const notes = person.biographies
    .map(({ value }) => value)
    .filter((value) => value !== "");
  if (notes.length > 0) {
    put(card, "NOTE", escaped(notes.join("\n\n")));
  }
  if (person.photo_url !== null) {
    put(card, "PHOTO", person.photo_url, ["VALUE=uri"]);
  }
  const labels = labelNames(person.labels, groupNames);
  if (labels.length > 0) {
    put(card, "CATEGORIES", labels.map(escaped).join(","));
  }
};

const cardOf = (
  person: PersonDetails,
  groupNames: ReadonlyMap<string, string>
) => {
  const card: Card = { item: 0, lines: ["BEGIN:VCARD", "VERSION:3.0"] };
  putName(card, person);
  putWork(card, person);
  putReach(card, person);
  putDates(card, person);
  putOthers(card, person);
  putAbout(card, person, groupNames);
  card.lines.push("END:VCARD");
  return card.lines.map((line) => `${folded(line)}${CRLF}`).join("");
};

/** People as one vCard 3.0 file, a card each. */
export const vcardOf = (
  people: readonly PersonDetails[],
  groupNames: ReadonlyMap<string, string>
) => people.map((person) => cardOf(person, groupNames)).join("");
