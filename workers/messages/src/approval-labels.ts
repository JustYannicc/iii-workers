import { displayName, reference, UUID } from "./display.ts";

export { reference as senderLabel } from "./display.ts";

// Matrix handles can embed the same UUID as the name. Keep the server and
// distinguish same-named contacts without showing the UUID twice.
const REPEATED_ID = new RegExp(
  String.raw`(${UUID.source}) \((@[a-z0-9._-]+_\1:[^()]+|\1)\)`,
  "giu"
);
const CONTACT = new RegExp(
  `@([a-z0-9._-]+)_(${UUID.source}):|${UUID.source}`,
  "giu"
);

export const recipientLabel = (network: string, value: string) => {
  const label = network.trim();
  return value
    .replaceAll(REPEATED_ID, "$2")
    .replaceAll(
      CONTACT,
      (match, prefix: string | undefined, ghost: string | undefined) => {
        const id = reference(ghost ?? match);
        if (prefix === undefined) {
          return `${label} user ${id}`;
        }
        // Keep a different bridge prefix visible, even on the same homeserver.
        return prefix === label.toLowerCase()
          ? `${label} user ${id} on `
          : `@${reference(prefix)}_${id}:`;
      }
    );
};

// In older calls a Signal ghost may be cut before the first UUID separator.
// Other bridges also use phone numbers and handles, so require the separator.
const CLIPPED_ID =
  / \((?:@(?<prefix>[a-z0-9._-]+)_)?(?<fragment>[0-9a-f-]{1,35})…(?=, |$)/giu;
const NIL_UUID = "00000000-0000-0000-0000-000000000000";

export const seenBy = (network: string, recipients: string) => {
  const label = network.trim();
  const pending = recipients.replaceAll(
    CLIPPED_ID,
    (match, prefix: string | undefined, fragment: string) => {
      const signalGhost =
        label.toLowerCase() === "signal" && prefix?.toLowerCase() === "signal";
      const zeroed = fragment.replaceAll(/[0-9a-f]/giu, "0");
      if (
        (!signalGhost && !fragment.includes("-")) ||
        !NIL_UUID.startsWith(zeroed)
      ) {
        return match;
      }
      return ` (incomplete ${label} id)`;
    }
  );
  return recipientLabel(network, pending);
};

interface NamedPerson {
  readonly id?: string;
  readonly phone?: string;
  readonly email?: string;
  readonly username?: string;
  readonly name: string;
}

export const named = (network: string, person: NamedPerson) => {
  // Every one the call names: a phone beside an email may be somebody else's.
  const handles = [person.id, person.phone, person.email, person.username]
    .filter((each) => each !== undefined && each !== "")
    .join(", ");
  const label =
    displayName(person.name, person.id ?? "") ?? `a ${network} contact`;
  return handles === ""
    ? label
    : `${label} (${recipientLabel(network, handles)})`;
};

export const namesOf = (
  network: string,
  people: readonly NamedPerson[] = [],
  empty = "nobody"
) => people.map((person) => named(network, person)).join(", ") || empty;

/** The recipients of a chat with nobody else in it, and of one whose others are not known. */
export const NOBODY_ELSE = "nobody but the account";
export const NOT_KNOWN = "others who are not known";

/** What a call's `from` says: the account's id, and the name shown beside it, if any. */
export const fromParts = (from: string) => {
  const said = from.trim();
  const at = said.lastIndexOf(" (");
  return said.endsWith(")") && at > 0
    ? { id: said.slice(at + 2, -1), name: said.slice(0, at) }
    : { id: said, name: undefined };
};
