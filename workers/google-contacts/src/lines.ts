// The lines a person approves.
import { whole } from "./words.ts";
import type { Line } from "./words.ts";

interface Whose {
  readonly account?: string | undefined;
}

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
    `Replace the photo of the contact ${input.name === null ? "WITHOUT A NAME" : whole(input.name)} (${input.resource_name}) with ${imageSaid(input.photo)}. Nothing here brings the OLD PHOTO back${isAmple ? ". Google Contacts may, for 30 days, by undoing ALL changes to contacts since" : ""}`,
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
