// Only for approval summaries. The call and the checks before dispatch keep the original ids.
import { createHash } from "node:crypto";

import { isSignal, UUID } from "./recipients.ts";

const reference = (uuid: string) =>
  `#${createHash("sha256").update(uuid).digest("hex").slice(0, 12)}`;

export const senderLabel = (value: string) => value.replaceAll(UUID, reference);

// A Signal member can have a UUID for a name, a Matrix id like @signal_<UUID>:example.org,
// or both. Keep the server visible and distinguish contacts even when their names match.
// When the display name repeats the id, show the more specific handle once.
const REPEATED_ID = new RegExp(
  String.raw`(${UUID.source}) \((@signal_\1:[^()]+|\1)\)`,
  "giu"
);
const SIGNAL_USER = new RegExp(
  `@signal_(${UUID.source}):|${UUID.source}`,
  "giu"
);

export const recipientLabel = (network: string, value: string) => {
  if (!isSignal(network)) {
    return value;
  }
  return value
    .replaceAll(REPEATED_ID, "$2")
    .replaceAll(SIGNAL_USER, (match, ghost: string | undefined) => {
      const id = reference((ghost ?? match).toLowerCase());
      return ghost === undefined
        ? `Signal user ${id}`
        : `Signal user ${id} on `;
    });
};

// Older calls can carry an incomplete UUID. Without the Matrix prefix or
// the first UUID separator, the fragment could be a phone number or username.
const CLIPPED_ID =
  / \((?:@signal_[0-9a-f-]{1,35}|[0-9a-f]{8}-[0-9a-f-]{0,26})…(?=, |$)/giu;

export const seenBy = (network: string, recipients: string) =>
  isSignal(network)
    ? recipientLabel(
        network,
        recipients.replaceAll(CLIPPED_ID, " (incomplete Signal id)")
      )
    : recipients;

interface NamedPerson {
  readonly id: string;
  readonly name: string;
}

export const named = (network: string, person: NamedPerson) =>
  recipientLabel(network, `${person.name} (${person.id})`);

export const namesOf = (
  network: string,
  people: readonly NamedPerson[] = [],
  empty = "nobody"
) => people.map((person) => named(network, person)).join(", ") || empty;
