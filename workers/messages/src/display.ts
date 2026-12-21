import { createHash } from "node:crypto";

import type { NamedContact } from "./contracts.ts";
import type { Chat, Person } from "./model.ts";

export const UUID = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/giu;

/** A backend may repeat a room or member id in place of a name. */
export const displayName = (name: string | undefined, ...ids: string[]) => {
  const value = name?.trim();
  if (
    value === undefined ||
    value === "" ||
    ids.includes(value) ||
    value.search(UUID) !== -1
  ) {
    return;
  }
  return name;
};

/** Stable references distinguish equally named contacts and accounts without printing UUIDs. */
export const shortReference = (uuid: string) =>
  `#${createHash("sha256").update(uuid).digest("hex").slice(0, 12)}`;

export const reference = (value: string) =>
  value.replaceAll(UUID, shortReference);

// History and directory entries carry no network. A write does, so check
// its actual label. "A Contact" is a real name. A clipped handle ends in ….
const CONTACT_LABEL = /^a (?:(?<network>[^()]+) )?contact(?: \(.*[)…])?$/u;

export const generatedName = (name: string, network?: string) => {
  const match = CONTACT_LABEL.exec(name.trim());
  const label = match?.groups?.network;
  return (
    match !== null &&
    (network === undefined ||
      label === undefined ||
      label.trim().toLowerCase() === network.trim().toLowerCase())
  );
};

export const personLabel = (person: Person): Person => {
  if (
    person.name === undefined ||
    displayName(person.name, person.id) !== undefined
  ) {
    return person;
  }
  const { name: _name, ...identity } = person;
  return identity;
};

// Old bridge rows used a display label as a sender name. Keep live
// directory and chat names intact when the network supplies them.
export const storedSender = (person: Person): Person => {
  if (person.name !== undefined && generatedName(person.name)) {
    const { name: _name, ...identity } = person;
    return identity;
  }
  return personLabel(person);
};

// The card shows at most 256 code points per string. Keep every part of a
// long directory query visible and covered by the approval receipt.
const CARD_LIMIT = 256;
const LOOKUP_PARTS = new RegExp(`.{1,${CARD_LIMIT}}`, "gsu");

const lookupForCard = (query: string) => {
  const parts = query.match(LOOKUP_PARTS);
  return parts !== null && parts.length > 1 ? parts : query;
};

/** A directory name identical to a label needs the same lookup as the label. */
export const directoryEntry = (
  person: Person,
  query: string,
  includeLabelLookup = true
): Person & NamedContact => {
  const name = displayName(person.name, person.id);
  return name === undefined || (includeLabelLookup && generatedName(name))
    ? {
        ...person,
        name: name ?? "a contact",
        name_lookup: lookupForCard(query),
      }
    : { ...person, name };
};

export const clipped = (words: string, most: number) => {
  // Code points, as approval-gate counts them.
  const points = words.match(/./gsu) ?? [];
  return points.length <= most
    ? words
    : `${points.slice(0, most - 1).join("")}…`;
};

export const titleOf = (
  chat: Pick<Chat, "id" | "network" | "participants" | "title">
) => {
  const title = displayName(chat.title, chat.id);
  if (
    title !== undefined &&
    !chat.participants.some((person) => person.id === title.trim())
  ) {
    return title;
  }
  const others = chat.participants
    .filter((person) => person.is_self !== true)
    .map(
      (person) =>
        displayName(person.name, person.id) ?? `a ${chat.network} contact`
    );
  return clipped(others.join(", ") || chat.network, CARD_LIMIT);
};
