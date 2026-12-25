// The lines of what takes something from the person that nothing gives back.
import { listing } from "./setting-lines.ts";
import { addressed, quoted, whole } from "./words.ts";
import type { Line } from "./words.ts";

interface Whose {
  readonly account?: string | undefined;
}

// "Immediately and permanently deletes the specified draft. Does not simply trash it":
// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.drafts/delete
export const draftLine = (
  input: Whose & {
    readonly snippet: string;
    readonly subject: string | null;
    readonly to: string | null;
  }
): Line => ({
  account: input.account,
  says: ({ isAmple, most }) =>
    `Delete a draft FOR GOOD, not to the bin${isAmple ? ", with any files in it; a send scheduled of it does not go out" : ""}: ${listing(
      input.subject === null
        ? "no subject"
        : `subject ${quoted(input.subject, most)}`,
      input.to === null ? "to nobody yet" : `to ${quoted(input.to, most)}`,
      input.snippet === "" ? "no text" : `text ${quoted(input.snippet, most)}`
    )}`,
});

// It "removes it from any messages and threads that it is applied to":
// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.labels/delete
export const labelLine = (input: Whose & { readonly name: string }): Line => ({
  account: input.account,
  says: ({ isAmple }) =>
    `Delete the label ${whole(input.name)} FOR GOOD and take it off every mail. The mails stay${isAmple ? ", but nothing says any more which of them had it" : ""}`,
});

// Spam and the bin are emptied after 30 days: https://support.google.com/mail/answer/7401
export const blockLine = (
  input: Whose & { readonly address: string }
): Line => ({
  account: input.account,
  says: ({ isAmple }) =>
    `Keep all later mail from ${addressed(input.address)} out of the inbox: it goes to SPAM${isAmple ? ", or to the BIN where Gmail takes no Spam in a filter," : " or the BIN"} and is GONE after 30 days`,
});

/** Milliseconds since 1970 as a day; what is none, as it is written. */
const daySaid = (ms: string) => {
  const at = new Date(Number(ms));
  return /^\d+$/u.test(ms) && !Number.isNaN(at.getTime())
    ? at.toISOString().slice(0, 10)
    : whole(ms);
};

// No answer of Google's carries the key, only the certificate:
// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.settings.sendAs.smimeInfo
export const certificateLine = (
  input: Whose & {
    readonly expiration: string | null;
    readonly id: string;
    readonly isDefault: boolean;
    readonly issuerCn: string | null;
    readonly sendAsEmail: string;
  }
): Line => ({
  account: input.account,
  says: ({ isAmple }) =>
    `Delete an S/MIME certificate of ${addressed(input.sendAsEmail)} and its key FOR GOOD: ${listing(
      whole(input.id),
      input.issuerCn === null
        ? "no issuer named"
        : `issued by ${whole(input.issuerCn)}`,
      input.expiration === null
        ? "no end named"
        : `valid until ${daySaid(input.expiration)}`,
      input.isDefault ? "the one the address uses" : "not the one it uses"
    )}${isAmple ? ". Only somebody who has its file can add it again" : ""}`,
});

// "Gmail can't restore or decrypt any messages that were encrypted by an obliterated key", and the
// person and "administrators lose access to reading" them:
// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.settings.cse.keypairs/obliterate
export const keyPairLine = (
  input: Whose & {
    readonly keyPairId: string;
    readonly subjectEmailAddresses: readonly string[];
  }
): Line => ({
  account: input.account,
  says: ({ isAmple }) =>
    `Destroy the encryption key pair ${whole(input.keyPairId)} of ${
      input.subjectEmailAddresses.map(addressed).join(", ") ||
      "no address Google names"
    } FOR GOOD: ${isAmple ? "mail encrypted with it can never be read again, not by an administrator either" : "nobody can read mail encrypted with it again"}`,
});
