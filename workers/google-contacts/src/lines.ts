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
  says: () =>
    `Replace the photo of the contact ${input.name === null ? "WITHOUT A NAME" : whole(input.name)} (${input.resource_name}) with ${imageSaid(input.photo)}. The old photo is gone FOR GOOD`,
});

export const addDelegateLine = (
  input: Whose & { readonly email: string }
): Line => ({
  account: input.account,
  says: () =>
    `Let ${whole(input.email)} see and change ALL contacts of the account, and see personal details of its profile, hidden ones too`,
});

export const removeDelegateLine = (
  input: Whose & { readonly email: string }
): Line => ({
  account: input.account,
  says: () =>
    `Take away from ${whole(input.email)} the right to see and change the account's contacts`,
});
