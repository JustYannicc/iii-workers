import { Effect } from "effect";

import type {
  chatsAdmins,
  chatsCreate,
  chatsMembers,
  chatsStart,
  peopleBlock,
} from "./contracts.ts";
import { generatedName } from "./display.ts";
import { Refused } from "./model.ts";

type Changes = typeof chatsMembers.input.Type | typeof chatsAdmins.input.Type;
type WithPeople =
  | Changes
  | typeof chatsCreate.input.Type
  | typeof chatsStart.input.Type
  | typeof peopleBlock.input.Type;

export const everyoneNamed = (input: Changes) => [
  ...(input.add ?? []),
  ...(input.remove ?? []),
];

const contactsOf = (input: WithPeople) => {
  if ("person" in input) {
    return [input.person];
  }
  return "people" in input ? input.people : everyoneNamed(input);
};

const missingLookup = (input: WithPeople) =>
  contactsOf(input).some(
    (person) =>
      person.name_lookup === undefined &&
      generatedName(person.name, input.network)
  );

// No directory call here. checkedPeople repeats the lookup after approval.
export const checkContactNames = (input: WithPeople) =>
  missingLookup(input)
    ? Effect.fail(
        new Refused({
          backend: "messages",
          reason:
            "For a generated contact label, copy name and name_lookup from messages::people::search.",
        })
      )
    : Effect.void;
