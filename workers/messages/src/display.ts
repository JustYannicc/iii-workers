import { createHash } from "node:crypto";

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
export const reference = (value: string) =>
  value.replaceAll(
    UUID,
    (uuid) => `#${createHash("sha256").update(uuid).digest("hex").slice(0, 12)}`
  );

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
  return others.join(", ") || chat.network;
};
