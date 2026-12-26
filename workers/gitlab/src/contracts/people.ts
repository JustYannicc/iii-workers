// Single people put on a merge request or an issue, or taken off, beside the fields that replace them all:
// what an edit takes for it, what is wrong with a call, and what the person reads.

import { people } from "../said.ts";
import { optional, Usernames } from "./shapes.ts";

export const oneAssignee = {
  add_assignees: optional(
    Usernames,
    "Who to assign besides those it has, by username without the @. Not with assignees."
  ),
  remove_assignees: optional(
    Usernames,
    "Who to take off its assignees, by username without the @; the others stay. Not with assignees."
  ),
};
export const oneReviewer = {
  add_reviewers: optional(
    Usernames,
    "Who to ask for a review besides those it has, by username without the @. Not with reviewers."
  ),
  remove_reviewers: optional(
    Usernames,
    "Who to take off its reviewers, by username without the @; the others stay. Not with reviewers."
  ),
};

type Named = typeof Usernames.Type | undefined;
/** The people an edit names, all of them or one by one; an issue has no reviewers. */
export interface People {
  readonly add_assignees?: Named;
  readonly add_reviewers?: Named;
  readonly assignees?: Named;
  readonly remove_assignees?: Named;
  readonly remove_reviewers?: Named;
  readonly reviewers?: Named;
}

const wrongIn = (
  what: "assignees" | "reviewers",
  all: Named,
  added: Named,
  removed: Named
) => {
  const isOne = added !== undefined || removed !== undefined;
  if (all !== undefined && isOne) {
    return `give ${what}, which replaces all of them, or add_${what} and remove_${what}, not both`;
  }
  const off = new Set(removed?.map((name) => name.toLowerCase()));
  return (added ?? []).some((name) => off.has(name.toLowerCase()))
    ? `add_${what} and remove_${what} name the same person`
    : undefined;
};
export const wrongPeople = (call: People) =>
  wrongIn(
    "assignees",
    call.assignees,
    call.add_assignees,
    call.remove_assignees
  ) ??
  wrongIn(
    "reviewers",
    call.reviewers,
    call.add_reviewers,
    call.remove_reviewers
  );

/** Whom it names one by one, for what a line says of who is told. */
export const singly = (call: People) => [
  ...(call.add_assignees ?? []),
  ...(call.add_reviewers ?? []),
  ...(call.remove_assignees ?? []),
  ...(call.remove_reviewers ?? []),
];

const said = (does: string, names: Named, after = "") =>
  names !== undefined && `${does} ${people(names)}${after}`;
/** What it does to them one by one, as the parts of a line. */
export const singlySaid = (call: People) => [
  said("assign", call.add_assignees),
  said("unassign", call.remove_assignees),
  said("ask", call.add_reviewers, " for a review"),
  said("no longer ask", call.remove_reviewers, " for a review"),
];

/** Every list an edit names somebody in. */
export const allNamed = (call: People) => [
  call.assignees,
  call.reviewers,
  call.add_assignees,
  call.add_reviewers,
  call.remove_assignees,
  call.remove_reviewers,
];
