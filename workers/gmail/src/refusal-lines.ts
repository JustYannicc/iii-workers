// The lines of what will ask the person once its route is built; each refuses every call today.
import { listing } from "./setting-lines.ts";
import { quoted, whole } from "./words.ts";
import type { Line } from "./words.ts";

interface Whose {
  readonly account?: string | undefined;
}

// Of a mail moved to Spam by hand Google "receives a copy of the email and any attachments"; where a
// reported one goes is not said: https://support.google.com/mail/answer/8253
export const phishingLine = (
  input: Whose & { readonly message_id: string }
): Line => ({
  account: input.account,
  says: () =>
    `Report the mail ${whole(input.message_id)} to Google as phishing: Google gets a copy, files too, and it may go to Spam`,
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
          `file ${whole(filename)} (${whole(mime_type)}, ${Math.floor((data.length * 3) / 4)} bytes)`
      ),
      input.passcode !== undefined &&
        // Without one, whoever does not use Gmail still gets a passcode, by mail:
        // https://support.google.com/mail/answer/7674059
        (input.passcode === "sms" ? "a passcode by SMS" : "no passcode by SMS")
    )}`,
});

const KEPT = {
  archive: "archived here",
  dispositionUnspecified: undefined,
  leaveInInbox: "left in the inbox",
  markRead: "marked read here",
  trash: "put in the BIN here, gone after 30 days",
} as const;

// "We forward all new messages to the account, except for spam", and filters forward by themselves
// (https://support.google.com/mail/answer/10957). It needs an address, and "you can't set this field
// to dispositionUnspecified" (https://developers.google.com/workspace/gmail/api/guides/forwarding_settings).
const forwardingRefused = (
  isOn: boolean,
  to: string | undefined,
  kept: keyof typeof KEPT | undefined
) => {
  if (isOn && (to ?? "") === "") {
    return "it does not say to whom; give emailAddress";
  }
  return kept === "dispositionUnspecified" || (isOn && kept === undefined)
    ? "it does not say what becomes of the mail here; give disposition as leaveInInbox, markRead, archive or trash"
    : undefined;
};

export const forwardAllLine = (
  input: Whose & {
    readonly disposition?: keyof typeof KEPT;
    readonly emailAddress?: string;
    readonly enabled?: boolean;
  }
): Line => ({
  account: input.account,
  refused: forwardingRefused(
    input.enabled === true,
    input.emailAddress,
    input.disposition
  ),
  says: () => {
    const to =
      input.emailAddress === undefined
        ? ""
        : ` to ${whole(input.emailAddress)}`;
    const kept =
      input.disposition === undefined ? undefined : KEPT[input.disposition];
    return input.enabled === true
      ? listing(`FORWARD ALL new mail but spam${to}`, kept)
      : `Stop forwarding all new mail${to}. Filters that forward go on forwarding now${kept === undefined ? "" : `. Kept as the setting for when it is on: ${kept}`}`;
  },
});

/** A line that is about one address. */
const about =
  <K extends string>(key: K, say: (address: string) => string) =>
  (input: Whose & { readonly [Key in K]: string }): Line => ({
    account: input.account,
    says: () => say(whole(input[key])),
  });

// "In some cases" the address is mailed to confirm it; one of the same organization can be used
// without: https://developers.google.com/workspace/gmail/api/guides/forwarding_settings
export const addForwardingLine = about(
  "forwardingEmail",
  (to) =>
    `Let mail be forwarded to ${to}; nothing is forwarded yet. Google may mail that address to confirm it, or take it at once in the same organization`
);
// What still forwards to a deleted one is not said:
// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.settings.forwardingAddresses/delete
export const removeForwardingLine = about(
  "forwardingEmail",
  (to) =>
    `Take away the forwarding address ${to}: what is forwarded there may stop, and it has to be confirmed again to be used`
);
// Gmail's page invites them by mail (https://support.google.com/mail/answer/138350); the API lets them
// in "without sending any verification email", to "view and add contacts" as well
// (https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.settings.delegates).
export const addDelegateLine = about(
  "delegateEmail",
  (who) =>
    `Let ${who} read, send and delete ALL mail of the account, and maybe see and add contacts. Google may invite them first or let them in at once`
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

// "If ownership verification is required" Google mails the address
// (https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.settings.sendAs/create),
// and recipients may see the account's own beside it (https://support.google.com/mail/answer/22370).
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
  says: ({ isAmple, most }) =>
    listing(
      `Add ${whole(input.sendAsEmail)} to send from; Google may mail it to confirm`,
      isAmple && "whoever gets such mail may see the account's own address too",
      input.displayName !== undefined &&
        (input.displayName === ""
          ? "the account's own name"
          : `name ${whole(input.displayName)}`),
      input.replyToAddress !== undefined &&
        (input.replyToAddress === ""
          ? "no address for answers"
          : `ANSWERS GO TO ${whole(input.replyToAddress)}`),
      input.signature !== undefined &&
        (input.signature === ""
          ? "NO signature"
          : `signature ${quoted(input.signature, most)}`),
      input.treatAsAlias !== undefined &&
        (input.treatAsAlias ? "an alias" : "not an alias")
    ),
});

// "New Gmailify and POP setups are closed", and what is set up ends in January 2027:
// https://support.google.com/mail/answer/17101213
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
    )}. Gmail takes no new ones`,
});

// Removing one "revokes any verification that may have been required for using it":
// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.settings.sendAs/delete
export const removeSendAsLine = about(
  "sendAsEmail",
  (address) =>
    `Take away ${address} as an address to send from, with its name and signature, FOR GOOD: to be used again it has to be added, and maybe confirmed, again`
);

export const saveTemplateLine = (
  input: Whose & { readonly draft_id: string; readonly replace_id?: string }
): Line => ({
  account: input.account,
  says: () =>
    `Save the draft ${whole(input.draft_id)} as a template${input.replace_id === undefined ? "" : `, over the template ${whole(input.replace_id)}, which is then GONE for good`}`,
});

// "This operation cannot be undone":
// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/delete
export const deleteForeverLine = (
  input: Whose & { readonly ids: readonly string[] }
): Line => ({
  account: input.account,
  people: input.ids.map(whole),
  says: ({ people }) =>
    `Delete ${input.ids.length === 1 ? "a mail" : `${input.ids.length} mails`} FOR GOOD, not to the bin: ${people}`,
});
export const emptyTrashLine = ({ account }: Whose): Line => ({
  account,
  says: () => "Delete ALL mail in the bin FOR GOOD",
});
export const emptySpamLine = ({ account }: Whose): Line => ({
  account,
  says: () => "Delete ALL mail in Spam FOR GOOD",
});
