import { displayName, reference, UUID } from "./display.ts";

export { reference as senderLabel } from "./display.ts";

// Matrix handles can embed the same UUID as the name. Keep the server and
// distinguish same-named contacts without showing the UUID twice.
const REPEATED_ID = new RegExp(
  String.raw`(${UUID.source}) \((@[a-z0-9.-]+_\1:[^()]+|\1)\)`,
  "giu"
);
const CONTACT = new RegExp(
  `@([a-z0-9.-]+)_(${UUID.source}):|${UUID.source}`,
  "giu"
);

export const recipientLabel = (network: string, value: string) => {
  const label = network.trim();
  return value
    .replaceAll(REPEATED_ID, "$2")
    .replaceAll(
      CONTACT,
      (match, prefix: string | undefined, ghost: string | undefined) => {
        const id = reference((ghost ?? match).toLowerCase());
        if (prefix === undefined) {
          return `${label} user ${id}`;
        }
        // Keep a different bridge prefix visible, even on the same homeserver.
        return prefix.toLowerCase() === label.toLowerCase()
          ? `${label} user ${id} on `
          : `@${prefix}_${id}:`;
      }
    );
};

// Older calls can carry an incomplete UUID. Without the Matrix prefix or
// the first UUID separator, the fragment could be a phone number or username.
const CLIPPED_ID =
  / \((?:@[a-z0-9.-]+_[0-9a-f-]{1,35}|[0-9a-f]{8}-[0-9a-f-]{0,26})…(?=, |$)/giu;

export const seenBy = (network: string, recipients: string) =>
  recipientLabel(
    network,
    recipients.replaceAll(CLIPPED_ID, () => ` (incomplete ${network.trim()} id)`)
  );

interface NamedPerson {
  readonly id?: string;
  readonly phone?: string;
  readonly email?: string;
  readonly username?: string;
  readonly name: string;
}

export const named = (network: string, person: NamedPerson) => {
  const handle =
    person.id ?? person.phone ?? person.email ?? person.username ?? "";
  const label =
    displayName(person.name, person.id ?? "") ?? `a ${network} contact`;
  return handle === ""
    ? label
    : `${label} (${recipientLabel(network, handle)})`;
};

export const namesOf = (
  network: string,
  people: readonly NamedPerson[] = [],
  empty = "nobody"
) => people.map((person) => named(network, person)).join(", ") || empty;
