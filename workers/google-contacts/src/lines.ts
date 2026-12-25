// The lines a person approves.
import { whole } from "./words.ts";
import type { Line } from "./words.ts";

interface Whose {
  readonly account?: string | undefined;
}

/** What a contact or a label is called, whole. */
const called = (name: string | null) =>
  name === null ? "WITHOUT A NAME" : whole(name);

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
    readonly name: string | null;
    readonly photo: string;
    readonly resource_name: string;
  }
): Line => ({
  account: input.account,
  // Google Contacts can "undo all the changes you made to your contacts during the past 30 days, all
  // at once", and does not say whether a photo comes back with them:
  // https://support.google.com/contacts/answer/7280886
  says: ({ isAmple }) =>
    `Replace the photo of the contact ${called(input.name)} (${input.resource_name}) with ${imageSaid(input.photo)}. Nothing here brings the OLD PHOTO back${isAmple ? ". Google Contacts may, for 30 days, by undoing ALL changes to contacts since" : ""}`,
});

// Delegates edit and delete contacts, manage the Other contacts, and find "personal information from
// your profile, regardless of the visibility settings": https://support.google.com/contacts/answer/2590392
export const addDelegateLine = (
  input: Whose & { readonly email: string }
): Line => ({
  account: input.account,
  says: () =>
    `Let ${whole(input.email)} see, change and delete ALL contacts of the account, its Other contacts too, and see personal details of its profile, hidden ones too`,
});

export const removeDelegateLine = (
  input: Whose & { readonly email: string }
): Line => ({
  account: input.account,
  says: () =>
    `Take away from ${whole(input.email)} the right to see, change and delete the account's contacts`,
});

interface Several extends Whose {
  readonly names: readonly (string | null)[];
  readonly resource_names: readonly string[];
}
const allOf = ({ names, resource_names: ids }: Several) =>
  ids.map((id, at) => `${called(names[at] ?? null)} (${id})`);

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

export const deletePeopleLine = (input: Several): Line => ({
  account: input.account,
  people: allOf(input),
  says: ({ isAmple, people }) =>
    `Delete ${input.resource_names.length === 1 ? "the contact" : `${input.resource_names.length} contacts:`} ${people}. ${binSaid(input.resource_names.length, isAmple)}`,
});

export const mergeLine = (input: Several): Line => {
  const [kept, ...gone] = allOf(input);
  return {
    account: input.account,
    people: gone,
    says: ({ isAmple, people }) =>
      `Merge into the contact ${kept ?? ""} and DELETE ${people}. LOST: photos, and names and birthdays the first has too. ${binSaid(gone.length, isAmple)}`,
  };
};

export const deletePhotoLine = (
  input: Whose & {
    readonly name: string | null;
    readonly resource_name: string;
  }
): Line => ({
  account: input.account,
  says: ({ isAmple }) =>
    `Delete the photo of the contact ${called(input.name)} (${input.resource_name}). Nothing here brings it back${isAmple ? ". Google Contacts may, for 30 days, by undoing ALL changes to contacts since" : ""}`,
});

// "deleteContacts: Set to true to also delete the contacts in the specified group":
// https://developers.google.com/people/api/rest/v1/contactGroups/delete
export const deleteGroupLine = (
  input: Whose & {
    readonly delete_contacts?: boolean;
    readonly member_count: number | null;
    readonly name: string | null;
  }
): Line => ({
  account: input.account,
  says: ({ isAmple }) => {
    const count = input.member_count;
    const contacts =
      count === null
        ? "contacts, Google does not say how many"
        : `${count} ${count === 1 ? "contact" : "contacts"}`;
    return input.delete_contacts === true
      ? `Delete the label ${called(input.name)} AND EVERY CONTACT in it: ${contacts}. ${isAmple ? "Google Contacts may keep the contacts in its bin for 30 days, or they are gone FOR GOOD" : "MAYBE FOR GOOD"}`
      : `Delete the label ${called(input.name)} FOR GOOD. Its contacts stay (${contacts})${isAmple ? ", but nothing says any more that they were in it" : ""}`;
  },
});

const idsSaid = (ids: readonly string[], what: string) =>
  `${ids.length} ${ids.length === 1 ? what : `${what}s`}`;

export const emptyTrashLine = (
  input: Whose & { readonly resource_names?: readonly string[] }
): Line => ({
  account: input.account,
  ...(input.resource_names !== undefined && { people: input.resource_names }),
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
  people: input.resource_names,
  says: ({ people }) =>
    `Delete ${idsSaid(input.resource_names, "other contact")}, NOT to the bin: ${people}. Only undoing ALL changes to contacts since brings them back, for 30 days`,
});
