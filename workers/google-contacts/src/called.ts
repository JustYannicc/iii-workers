/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a call that asks says a contact is called, and whether Google still says so: its name, or for
// a contact without one an address, number or company of its own, as Google Contacts shows it then.
import { Predicate, Schema } from "effect";

import type { Person } from "./contracts/person.ts";

export const Called = Schema.NullOr(
  Schema.Union([
    Schema.NonEmptyString,
    Schema.Struct({ known_by: Schema.NonEmptyString }),
  ])
);
export type Called = typeof Called.Type;

/** How to give it, for the functions that take it. */
export const HOW_CALLED =
  'the name google-contacts::people::get gives; for a contact without one { "known_by": … } with an email address or a phone number of it, or a company where it has neither, as written there; null only when it has none of these';

type Known = Pick<Person, "emails" | "name" | "organizations" | "phones">;

/** Without what is only blanks. */
const said = (all: readonly string[]) =>
  all.filter((each) => each.trim() !== "");

/**
 * What a contact is known by beside its name, the first ahead. A company only where it has no email
 * address and no phone number: two people of one name can work at the same one.
 */
const knownBy = ({ emails, organizations, phones }: Known) => {
  const own = said([...emails, ...phones].map(({ value }) => value));
  return own.length > 0
    ? own
    : said(organizations.flatMap(({ name }) => name ?? []));
};

/** Whether a contact has this among them; null is said of one that has none. */
const isKnownBy = (person: Known, words: string | null) => {
  const known = knownBy(person);
  return words === null ? known.length === 0 : known.includes(words);
};

/** A contact as a call has to say it. */
export const calledOf = (person: Known): Called => {
  const [first] = knownBy(person);
  return person.name ?? (first === undefined ? null : { known_by: first });
};

/** Whether Google says now what the call said. */
export const isCalled = (person: Known, given: Called) => {
  if (Predicate.isString(given) || person.name !== null) {
    return person.name === given;
  }
  return isKnownBy(person, given?.known_by ?? null);
};

/** A contact as a call that names many says it: by its name and by what tells it from another of that name. */
export interface KnownAs {
  readonly known_by: string | null;
  readonly name: string | null;
}

/** Whether Google says both now as the call said them. */
export const isKnownAs = (person: Known, { known_by, name }: KnownAs) =>
  person.name === name && isKnownBy(person, known_by);
