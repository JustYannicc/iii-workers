import * as Schema from "effect/Schema";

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

interface Contact {
  readonly id?: string;
  readonly name: string;
  readonly name_lookup?: string | readonly string[];
}

interface WithPeople {
  readonly network: string;
  readonly person?: Contact;
  readonly people?: readonly Contact[];
  readonly add?: readonly Contact[];
  readonly remove?: readonly Contact[];
}

// Only the hub checks names by id. A new chat can start by handle alone.
export const contactNames = Schema.makeFilter((input: WithPeople) => {
  const missing = (person: Contact) =>
    person.id !== undefined &&
    person.name_lookup === undefined &&
    generatedName(person.name, input.network);
  if (
    (input.person !== undefined && missing(input.person)) ||
    input.people?.some(missing) === true ||
    input.add?.some(missing) === true ||
    input.remove?.some(missing) === true
  ) {
    return "For a generated contact label, copy name and name_lookup from messages::people::search.";
  }
  return true;
});
