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
  'the name google-contacts::people::get gives; for a contact without one { "known_by": … } with an email address, a phone number or a company of it, as written there; null only when it has none of these';

type Known = Pick<Person, "emails" | "name" | "organizations" | "phones">;

/** What a contact without a name is known by, the first ahead. */
const knownBy = ({ emails, organizations, phones }: Known) =>
  [
    ...emails.map(({ value }) => value),
    ...phones.map(({ value }) => value),
    ...organizations.flatMap(({ name }) => name ?? []),
  ].filter((each) => each.trim() !== "");

/** A contact as a call has to say it. */
export const calledOf = (person: Known): Called => {
  const [first] = knownBy(person);
  return person.name ?? (first === undefined ? null : { known_by: first });
};

/** Whether Google says now what the call said. */
export const isCalled = (person: Known, said: Called) => {
  if (Predicate.isString(said) || person.name !== null) {
    return person.name === said;
  }
  const known = knownBy(person);
  return said === null ? known.length === 0 : known.includes(said.known_by);
};
