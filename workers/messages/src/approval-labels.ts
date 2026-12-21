import { displayName, reference, UUID } from "./display.ts";

export { reference as senderLabel } from "./display.ts";

// Matrix handles can embed the same UUID as the name. Keep the server and
// distinguish same-named contacts without showing the UUID twice.
const REPEATED_ID = new RegExp(
  String.raw`(${UUID.source}) \((@[a-z0-9.-]+_\1:[^()]+|\1)\)`,
  "giu"
);
const CONTACT = new RegExp(
  `@[a-z0-9.-]+_(${UUID.source}):|${UUID.source}`,
  "giu"
);

export const recipientLabel = (network: string, value: string) => {
  const label = network.trim();
  return value
    .replaceAll(REPEATED_ID, "$2")
    .replaceAll(CONTACT, (match, ghost: string | undefined) => {
      const id = reference((ghost ?? match).toLowerCase());
      return ghost === undefined
        ? `${label} user ${id}`
        : `${label} user ${id} on `;
    });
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
  readonly id: string;
  readonly name: string;
}

export const named = (network: string, person: NamedPerson) => {
  const label = displayName(person.name, person.id) ?? `a ${network} contact`;
  return `${label} (${recipientLabel(network, person.id)})`;
};

export const namesOf = (
  network: string,
  people: readonly NamedPerson[] = [],
  empty = "nobody"
) => people.map((person) => named(network, person)).join(", ") || empty;
