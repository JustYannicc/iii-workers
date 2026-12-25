// The lines of what will ask the person once its route is built; each refuses every call today.
import { listing } from "./setting-lines.ts";
import { quoted, whole } from "./words.ts";
import type { Line } from "./words.ts";

interface Whose {
  readonly account?: string | undefined;
}

export const phishingLine = (
  input: Whose & { readonly message_id: string }
): Line => ({
  account: input.account,
  says: () =>
    `Report the mail ${whole(input.message_id)} to Google as phishing: Google gets a copy, and it goes to Spam`,
});

const EXPIRES = {
  1: "a day",
  1825: "5 years",
  30: "a month",
  7: "a week",
  90: "3 months",
} as const;

const names = (list: readonly string[] | undefined, before = "") =>
  (list ?? []).map((each) => `${before}${whole(each)}`);

export const confidentialLine = (
  input: Whose & {
    readonly attachments?: readonly {
      readonly data: string;
      readonly filename: string;
      readonly mime_type: string;
    }[];
    readonly bcc?: readonly string[];
    readonly body?: string;
    readonly cc?: readonly string[];
    readonly expires_in_days: keyof typeof EXPIRES;
    readonly forward_message_id?: string;
    readonly from?: string;
    readonly html?: string;
    readonly passcode?: "none" | "sms";
    readonly reply_all?: boolean;
    readonly reply_to_message_id?: string;
    readonly subject?: string;
    readonly to?: readonly string[];
  }
): Line => ({
  account: input.account,
  people: [
    ...names(input.to),
    ...names(input.cc, "cc "),
    ...names(input.bcc, "BCC "),
  ],
  says: ({ most, people }) =>
    `Send a mail that expires in ${EXPIRES[input.expires_in_days]}: ${listing(
      people !== "" && `to ${people}`,
      input.reply_to_message_id !== undefined &&
        `answering ${whole(input.reply_to_message_id)}`,
      input.reply_all !== undefined &&
        (input.reply_all ? "to EVERYONE on it" : "to its sender alone"),
      input.forward_message_id !== undefined &&
        `forwarding ${whole(input.forward_message_id)} with its files`,
      input.from !== undefined && `from ${whole(input.from)}`,
      input.subject !== undefined && `subject ${quoted(input.subject, most)}`,
      input.body !== undefined && `text ${quoted(input.body, most)}`,
      input.html !== undefined && `HTML ${quoted(input.html, most)}`,
      ...(input.attachments ?? []).map(
        ({ data, filename, mime_type }) =>
          `file ${whole(filename)} (${mime_type}, ${Math.floor((data.length * 3) / 4)} bytes)`
      ),
      input.passcode !== undefined &&
        (input.passcode === "sms" ? "a passcode by SMS" : "no passcode")
    )}`,
});

const KEPT = {
  archive: "archived here",
  dispositionUnspecified: "what stays here not said",
  leaveInInbox: "left in the inbox",
  markRead: "marked read here",
  trash: "put in the BIN here",
} as const;

export const forwardAllLine = (
  input: Whose & {
    readonly disposition?: keyof typeof KEPT;
    readonly emailAddress?: string;
    readonly enabled?: boolean;
  }
): Line => ({
  account: input.account,
  says: () =>
    listing(
      `${input.enabled === true ? "FORWARD ALL new mail" : "Forward no more mail"}${input.emailAddress === undefined ? "" : ` to ${whole(input.emailAddress)}`}`,
      input.disposition !== undefined && KEPT[input.disposition]
    ),
});

/** A line that is about one address. */
const about =
  <K extends string>(key: K, say: (address: string) => string) =>
  (input: Whose & { readonly [Key in K]: string }): Line => ({
    account: input.account,
    says: () => say(whole(input[key])),
  });

export const addForwardingLine = about(
  "forwardingEmail",
  (to) =>
    `Let mail be forwarded to ${to}: Google mails that address to confirm it`
);
export const removeForwardingLine = about(
  "forwardingEmail",
  (to) => `Take away the forwarding address ${to}: mail no longer goes there`
);
export const addDelegateLine = about(
  "delegateEmail",
  (who) =>
    `Let ${who} read, send and delete ALL mail of the account: Google invites them`
);
export const removeDelegateLine = about(
  "delegateEmail",
  (who) => `Take away from ${who} the right to use the account's mail`
);
export const verifyLine = about(
  "sendAsEmail",
  (address) =>
    `Have Google mail ${address} again, to confirm it as an address to send from`
);

export const addSendAsLine = (
  input: Whose & {
    readonly displayName?: string;
    readonly replyToAddress?: string;
    readonly sendAsEmail: string;
    readonly signature?: string;
    readonly treatAsAlias?: boolean;
  }
): Line => ({
  account: input.account,
  says: ({ most }) =>
    listing(
      `Add ${whole(input.sendAsEmail)} to send from; Google mails it to confirm`,
      input.displayName !== undefined && `name ${whole(input.displayName)}`,
      input.replyToAddress !== undefined &&
        `ANSWERS GO TO ${whole(input.replyToAddress)}`,
      input.signature !== undefined &&
        `signature ${quoted(input.signature, most)}`,
      input.treatAsAlias !== undefined &&
        (input.treatAsAlias ? "an alias" : "not an alias")
    ),
});

export const checkMailLine = (
  input: Whose & {
    readonly address: string;
    readonly label?: string;
    readonly leave_copy?: boolean;
    readonly password: string;
    readonly port: number;
    readonly server: string;
    readonly ssl?: boolean;
    readonly username: string;
  }
): Line => ({
  account: input.account,
  says: () =>
    `Fetch the mail of ${whole(input.address)}: ${listing(
      `Google signs in at ${whole(`${input.server}:${input.port}`)} as ${whole(input.username)} with ${whole(input.password)}`,
      input.ssl !== undefined && (input.ssl ? "with SSL" : "WITHOUT SSL"),
      input.leave_copy !== undefined &&
        (input.leave_copy ? "a copy stays there" : "NO copy stays there"),
      input.label !== undefined && `label ${whole(input.label)}`
    )}`,
});
