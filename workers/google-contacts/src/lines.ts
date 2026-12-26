// The lines a person approves.
import { Predicate } from "effect";
import {
  address as addressPiece,
  approvalLine,
  count as counted,
  elseTotals,
  exact,
  joined,
  line,
  named,
  own,
} from "person-approval/line";
import type { ElseTotals } from "person-approval/line";

import type { Called, KnownAs } from "./called.ts";
import { whole } from "./words.ts";
import type { Line, SayAddress } from "./words.ts";

interface Whose {
  readonly account?: string | undefined;
}

/** Whether what a contact is known by is its mail address: it may be a phone number or a company too. */
const isMail = (known: string) => /^\S+@\S+$/u.test(known);

/** What a contact is called, whole; one without a name by what else tells who it is. */
const called = (name: Called, address: SayAddress) => {
  if (name === null) {
    return "WITHOUT NAME, EMAIL, PHONE OR COMPANY";
  }
  return Predicate.isString(name)
    ? whole(name)
    : `WITHOUT A NAME, ${isMail(name.known_by) ? address(name.known_by) : whole(name.known_by)}`;
};

/** The line of a call the contract refuses, whatever else it says. */
const refusedLine = (whose: Whose, why: string): Line => ({
  account: whose.account,
  says: () => `This will be REFUSED and changes nothing: ${why}`,
});

const KINDS = [
  ["iVBORw0KGgo", "PNG"],
  ["/9j/", "JPEG"],
  ["R0lGOD", "GIF"],
] as const;

/** An image by its kind and size, which is all a line can say of it. */
const imageSaid = (base64: string) => {
  const kind = KINDS.find(([start]) => base64.startsWith(start))?.[1];
  const bytes = Math.floor((base64.replace(/[=]+$/u, "").length * 3) / 4);
  return `${kind === undefined ? "an image of a kind nobody can tell" : `a ${kind} image`}, ${bytes} bytes`;
};

export const replacePhotoLine = (
  input: Whose & {
    readonly name: Called;
    readonly photo: string;
    readonly resource_name: string;
  }
): Line => ({
  account: input.account,
  // Google Contacts can "undo all the changes you made to your contacts during the past 30 days, all
  // at once", and does not say whether a photo comes back with them:
  // https://support.google.com/contacts/answer/7280886
  says: ({ address, isAmple }) =>
    `Replace the photo of the contact ${called(input.name, address)} (${input.resource_name}) with ${imageSaid(input.photo)}. Nothing here brings the OLD PHOTO back${isAmple ? ". Google Contacts may, for 30 days, by undoing ALL changes to contacts since" : ""}`,
});

// Delegates edit and delete contacts, manage the Other contacts, and find "personal information from
// your profile, regardless of the visibility settings": https://support.google.com/contacts/answer/2590392
export const addDelegateLine = (
  input: Whose & { readonly email: string }
): Line => ({
  account: input.account,
  says: ({ address }) =>
    `Let ${address(input.email)} see, change and delete ALL contacts of the account, its Other contacts too, and see personal details of its profile, hidden ones too`,
});

export const removeDelegateLine = (
  input: Whose & { readonly email: string }
): Line => ({
  account: input.account,
  says: ({ address }) =>
    `Take away from ${address(input.email)} the right to see, change and delete the account's contacts`,
});

interface Several extends Whose {
  readonly names: readonly Called[];
  readonly resource_names: readonly string[];
}
/** The most contacts the line of a merge has room for, by names of a few letters. */
const MOST_MERGED = 3;

/** Why a merge's contacts are refused whatever they are called; undefined when they are not. */
export const unfit = ({
  names,
  resource_names: ids,
}: Several): string | undefined => {
  if (new Set(ids).size !== ids.length) {
    return "it names a contact twice";
  }
  if (names.length !== ids.length) {
    return "its names and resource_names do not match, one for one";
  }
  return ids.length > MOST_MERGED
    ? `it names more than ${MOST_MERGED} contacts, which the line has no room for`
    : undefined;
};

const allOf = ({ names, resource_names: ids }: Several, address: SayAddress) =>
  ids.map((id, at) => `${called(names[at] ?? null, address)} (${id})`);

// "If you deleted a contact in the last 30 days, you can move it out of your Trash"
// (https://support.google.com/contacts/answer/7280886); of one deleted through the API Google does
// not say whether it goes there: https://developers.google.com/people/api/rest/v1/people/deleteContact
const binSaid = (count: number, isAmple: boolean) => {
  if (!isAmple) {
    return "MAYBE FOR GOOD";
  }
  const [them, are] = count === 1 ? ["it", "it is"] : ["them", "they are"];
  return `Google Contacts may keep ${them} in its bin for 30 days, or ${are} gone FOR GOOD`;
};

export const deletePersonLine = (
  input: Whose & { readonly name: Called; readonly resource_name: string }
): Line => ({
  account: input.account,
  says: ({ address, isAmple }) =>
    `Delete the contact ${called(input.name, address)} (${input.resource_name}). ${binSaid(1, isAmple)}`,
});

interface Contact extends KnownAs {
  readonly resource_name: string;
}
interface Many extends Whose {
  readonly contacts: readonly Contact[];
}

/** The most Google deletes in one request. */
export const MOST_DELETED = 500;

/** Why no approval helps a call that deletes many; undefined when one does. */
export const unfitMany = ({ contacts }: Many) => {
  if (contacts.length === 0) {
    return "it names no contact";
  }
  if (contacts.length > MOST_DELETED) {
    return "it names more than 500 contacts: delete the others in another call";
  }
  return new Set(contacts.map((each) => each.resource_name)).size ===
    contacts.length
    ? undefined
    : "it names a contact twice";
};

const known = (by: string) => (isMail(by) ? addressPiece(by) : exact(by));
/** One of several by its name and what else tells who it is, or its id where nothing does. */
const knownAs = ({ known_by, name, resource_name }: Contact) => {
  if (name !== null) {
    return line`${exact(name)} (${known(known_by ?? resource_name)})`;
  }
  return known_by === null
    ? line`WITHOUT NAME, EMAIL, PHONE OR COMPANY (${exact(resource_name)})`
    : line`WITHOUT A NAME, ${known(known_by)}`;
};

export const deletePeopleLine = ({ account, contacts }: Many): ElseTotals => {
  const isOne = contacts.length === 1;
  const actsFor = { account };
  // In both lines: nothing in the call says it.
  const bin = isOne
    ? own(
        "Google Contacts may keep it in its bin for 30 days, or it is gone FOR GOOD"
      )
    : own(
        "Google Contacts may keep them in its bin for 30 days, or they are gone FOR GOOD"
      );
  const what = isOne
    ? own("the contact")
    : line`${counted(contacts.length, "contact")}:`;
  return elseTotals(
    approvalLine(
      line`Delete ${what} ${joined(contacts.map(knownAs))}. ${bin}`,
      actsFor
    ),
    {
      actsFor,
      always: line`Delete ${isOne ? own("it") : own("them")} from your contacts. ${bin}`,
      parts: [
        named(
          contacts.map(
            ({ known_by, name, resource_name }) =>
              name ?? known_by ?? resource_name
          ),
          "contact"
        ),
      ],
    }
  );
};

// What a merge cannot carry over: photos, which connect cannot carry yet, "File as", which Google's
// API neither gives nor takes, and what a contact has once: "This field is a singleton for contact
// sources" (https://developers.google.com/people/api/rest/v1/people).
export const mergeLine = (input: Several): Line => {
  const why = unfit(input);
  if (why !== undefined) {
    return refusedLine(input, why);
  }
  const gone = input.resource_names.length - 1;
  const theirs = gone === 1 ? "its" : "their";
  return {
    account: input.account,
    people: (address) => allOf(input, address).slice(1),
    says: ({ address, isAmple, people }) => {
      const [kept = ""] = allOf(input, address);
      return isAmple
        ? `Merge into the contact ${kept} and DELETE ${people}. LOST: ${theirs} photo and "File as", and ${theirs} name, birthday and gender where the first has one. ${binSaid(gone, isAmple)}`
        : `Merge into ${kept}, DELETE ${people}. LOST: ${theirs} photo, "File as"; name, birthday, gender if the first has one. ${binSaid(gone, isAmple)}`;
    },
  };
};

export const deletePhotoLine = (
  input: Whose & {
    readonly name: Called;
    readonly resource_name: string;
  }
): Line => ({
  account: input.account,
  says: ({ address, isAmple }) =>
    `Delete the photo of the contact ${called(input.name, address)} (${input.resource_name}). Nothing here brings it back${isAmple ? ". Google Contacts may, for 30 days, by undoing ALL changes to contacts since" : ""}`,
});

interface Label extends Whose {
  readonly delete_contacts?: boolean;
  readonly member_count: number | null;
  readonly members?: readonly string[];
  readonly name: string | null;
}

/** The most members google-contacts::groups::get answers. */
const MOST_MEMBERS = 1000;

/** Why a label's deletion is refused whatever it is called; undefined when it is not. */
export const unfitLabel = ({
  delete_contacts: isWithContacts = false,
  member_count: count,
  members,
}: Label): string | undefined => {
  if (!isWithContacts) {
    return members === undefined
      ? undefined
      : "it names members, which belong to delete_contacts";
  }
  if (count === null) {
    return "nobody can say how many contacts would go";
  }
  if (count > MOST_MEMBERS) {
    return `more than ${MOST_MEMBERS} contacts would go`;
  }
  return members === undefined ||
    members.length !== count ||
    new Set(members).size !== count
    ? "it does not name each of the contacts that would go"
    : undefined;
};

// "deleteContacts: Set to true to also delete the contacts in the specified group":
// https://developers.google.com/people/api/rest/v1/contactGroups/delete
export const deleteGroupLine = (input: Label): Line => {
  const why = unfitLabel(input);
  if (why !== undefined) {
    return refusedLine(input, why);
  }
  const { member_count: count } = input;
  const label = input.name === null ? "WITHOUT A NAME" : whole(input.name);
  const contacts =
    count === null
      ? "contacts, Google does not say how many"
      : `${count} ${count === 1 ? "contact" : "contacts"}`;
  return {
    account: input.account,
    says: ({ isAmple }) =>
      input.delete_contacts === true
        ? `Delete the label ${label} AND EVERY CONTACT in it: ${contacts}. ${isAmple ? "Google Contacts may keep the contacts in its bin for 30 days, or they are gone FOR GOOD" : "MAYBE FOR GOOD"}`
        : `Delete the label ${label} FOR GOOD. Its contacts stay (${contacts})${isAmple ? ", but nothing says any more that they were in it" : ""}`,
  };
};

const idsSaid = (ids: readonly string[], what: string) =>
  `${ids.length} ${ids.length === 1 ? what : `${what}s`}`;

export const emptyTrashLine = (
  input: Whose & { readonly resource_names?: readonly string[] }
): Line => ({
  account: input.account,
  people: () => input.resource_names ?? [],
  says: ({ people }) =>
    input.resource_names === undefined
      ? "Delete ALL contacts in the bin FOR GOOD"
      : `Delete ${idsSaid(input.resource_names, "contact")} in the bin FOR GOOD: ${people}`,
});

export const undoChangesLine = (
  input: Whose & { readonly to: string }
): Line => ({
  account: input.account,
  says: () =>
    `Put ALL contacts back as they were at ${input.to}: every change since is lost`,
});

// "Contacts deleted from your Other contacts won't show in Trash. You can recover them if you undo all
// the changes within the past 30 days": https://support.google.com/contacts/answer/7280886
export const deleteOthersLine = (
  input: Whose & { readonly resource_names: readonly string[] }
): Line => ({
  account: input.account,
  people: () => input.resource_names,
  says: ({ people }) =>
    `Delete ${idsSaid(input.resource_names, "other contact")}, NOT to the bin: ${people}. Only undoing ALL changes to contacts since brings them back, for 30 days`,
});
