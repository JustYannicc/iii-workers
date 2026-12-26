// Whom a comment or a reply reaches, as the person approving it reads it: who is named in it, who it
// is handed to, and everybody else Google may tell.
import { naming } from "google-suite/mentions";
import type { SayAddress } from "google-suite/words";

/** Google mails each person as they set it for the document's comments. */
export const TOLD = "People in the document may get an email";

/** Whether the only one a text names is this person: "+" before an address is how Google names one. */
const namesOnly = (text: string, email: string, address: SayAddress) =>
  [email, `+${email}`].some(
    (each) => naming(text, address) === naming(each, address)
  );

/**
 * Whom a text names. Google promises a mail for "@" or "+" before an address in a new comment, says
 * nothing of a bare one or an edited comment, and lets each person turn those mails off:
 * https://support.google.com/docs/answer/65129
 * https://support.google.com/docs/answer/91588
 * Somebody the comment is handed to as well is said there, once.
 */
export const mentioned = (
  text: string,
  address: SayAddress,
  assignee?: string
) => {
  const named = naming(text, address);
  return named === "" ||
    (assignee !== undefined && namesOnly(text, assignee, address))
    ? ""
    : `${named} (Google may email them)`;
};

/** "The person you assigned the action item to will get an email": https://support.google.com/docs/answer/65129 */
export const handedTo = (
  email: string | undefined,
  address: SayAddress,
  how = "assigned"
) =>
  email === undefined ? "" : `, ${how} to ${address(email)}, who gets an email`;
