// Only for approval summaries. The call and the checks before dispatch keep the original ids.
import { createHash } from "node:crypto";

const UUID = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/giu;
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
  if (network.trim().toLowerCase() !== "signal") {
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
