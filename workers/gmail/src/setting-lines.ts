// The lines of what changes the account for later: settings, what is put in it, who is told.
import { nothingOf } from "./asks.ts";
import { headOf } from "./raw-head.ts";
import { addressed, quoted, whole } from "./words.ts";
import type { Line } from "./words.ts";

interface Whose {
  readonly account?: string | undefined;
}

/** Only what a call gives, in one row. */
export const listing = (...parts: readonly (string | false | undefined)[]) =>
  parts.filter((part) => part !== undefined && part !== false).join(", ");

const given = <A>(
  value: A | undefined,
  say: (value: A) => string
): string | undefined => (value === undefined ? undefined : say(value));

const yesNo = (value: boolean | undefined, yes: string, no: string) =>
  given(value, (is) => (is ? yes : no));

/** A long text, or that it is taken away. */
const textSaid = (what: string, text: string | undefined, most: number) =>
  given(text, (words) =>
    words === "" ? `NO ${what}` : `${what} ${quoted(words, most)}`
  );

/** Whether an automatic reply would end before it starts, which Google does not take. */
const endsFirst = (start: string | undefined, end: string | undefined) =>
  start !== undefined && end !== undefined && Number(start) >= Number(end);

/** Milliseconds since 1970 as a time; what is none, as it is written. */
const timeSaid = (ms: string) => {
  const at = new Date(Number(ms));
  // Without the seconds and their parts where there are none.
  return /^\d+$/u.test(ms) && !Number.isNaN(at.getTime())
    ? at.toISOString().replace(/(?::00)?\.000Z$/u, "Z")
    : whole(ms);
};

/** From when to when it answers. */
const timesSaid = (
  {
    endTime,
    startTime,
  }: { readonly endTime?: string; readonly startTime?: string },
  isOn: boolean,
  tight: number
) => {
  if (tight >= 1 && startTime !== undefined && endTime !== undefined) {
    return `${timeSaid(startTime)} to ${timeSaid(endTime)}`;
  }
  const noEnd = tight >= 1 ? "NO END" : "with NO END until it is turned off";
  const until =
    endTime === undefined ? isOn && noEnd : `until ${timeSaid(endTime)}`;
  const from = given(startTime, (at) => `from ${timeSaid(at)}`);
  return listing(from, until) || undefined;
};

// Who gets a vacation reply, and until when: "only available for Google Workspace users" is the limit
// to the own domain, and of a text and an HTML the HTML is used
// (https://developers.google.com/workspace/gmail/api/reference/rest/v1/VacationSettings). It can be
// on "indefinitely" (https://developers.google.com/workspace/gmail/api/guides/vacation_settings), and
// a signature "shows below the reply" (https://support.google.com/mail/answer/25922).
const vacationRefused = (input: {
  readonly enableAutoReply?: boolean;
  readonly endTime?: string;
  readonly responseBodyHtml?: string;
  readonly responseBodyPlainText?: string;
  readonly responseSubject?: string;
  readonly startTime?: string;
}) => {
  if (endsFirst(input.startTime, input.endTime)) {
    return "the vacation reply ends before it starts";
  }
  const texts = [
    input.responseSubject,
    input.responseBodyPlainText,
    input.responseBodyHtml,
  ];
  return input.enableAutoReply === true &&
    texts.every((text) => (text ?? "") === "")
    ? "a vacation reply needs a subject or a text"
    : undefined;
};

export const vacationLine = (
  input: Whose & {
    readonly enableAutoReply?: boolean;
    readonly endTime?: string;
    readonly responseBodyHtml?: string;
    readonly responseBodyPlainText?: string;
    readonly responseSubject?: string;
    readonly restrictToContacts?: boolean;
    readonly restrictToDomain?: boolean;
    readonly startTime?: string;
  }
): Line => ({
  account: input.account,
  refused: vacationRefused(input),
  says: ({ isAmple, most, tight }) => {
    const isOn = input.enableAutoReply === true;
    const isBesideHtml = (input.responseBodyHtml ?? "") !== "";
    const unused = isAmple ? "text (NOT used beside HTML)" : "UNUSED text";
    const what = listing(
      // Whom it reaches first, in the same words whatever room there is.
      yesNo(input.restrictToContacts, "only contacts", "not only contacts"),
      yesNo(
        input.restrictToDomain,
        "only the own domain (if Workspace)",
        "any domain"
      ),
      textSaid("subject", input.responseSubject, most),
      isBesideHtml && tight >= 1 && (input.responseBodyPlainText ?? "") !== ""
        ? "text UNUSED"
        : textSaid(
            isBesideHtml ? unused : "text",
            input.responseBodyPlainText,
            most
          ),
      textSaid("HTML", input.responseBodyHtml, most),
      isOn &&
        (isAmple ? "a signature, if one is set, below it" : "signature if set"),
      timesSaid(input, isOn, tight)
    );
    const isForAll =
      input.restrictToContacts !== true && input.restrictToDomain !== true;
    const answers = isForAll
      ? "Answer whoever writes, by itself"
      : "Answer mail by itself";
    const replaces = isAmple
      ? ". It replaces the whole vacation reply set now"
      : ". Replaces the old";
    return `${isOn ? answers : "Set the vacation reply, turned OFF"}: ${what === "" ? "nothing in it" : what}${tight >= 1 ? "" : replaces}`;
  },
});

// The default is also the address "sending a vacation auto-reply", and treatAsAlias "only applies to
// custom from aliases", which the account's own address, the only one changed here, is not:
// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.settings.sendAs
export const sendAsLine = (
  input: Whose & {
    readonly displayName?: string;
    readonly isDefault?: true;
    readonly replyToAddress?: string;
    readonly sendAsEmail: string;
    readonly signature?: string;
    readonly treatAsAlias?: boolean;
  }
): Line => ({
  account: input.account,
  refused: nothingOf({
    displayName: input.displayName,
    isDefault: input.isDefault,
    replyToAddress: input.replyToAddress,
    signature: input.signature,
    treatAsAlias: input.treatAsAlias,
  }),
  says: ({ isAmple, most }) =>
    `For mail sent from ${addressed(input.sendAsEmail)}: ${listing(
      given(input.replyToAddress, (to) =>
        to === "" ? "answers go to it again" : `ANSWERS GO TO ${addressed(to)}`
      ),
      given(input.displayName, (name) =>
        name === "" ? "NO name" : `name ${whole(name)}`
      ),
      textSaid("signature", input.signature, most),
      input.isDefault === true &&
        (isAmple
          ? "send from it unless told otherwise, vacation replies too"
          : "the default, for vacation replies too"),
      given(input.treatAsAlias, (is) =>
        listing(
          is ? "an alias" : "not an alias",
          isAmple && "which only counts for an added address"
        )
      )
    )}`,
});

// A mail goes when it is "marked as deleted and expunged from the last visible IMAP folder"
// (https://developers.google.com/workspace/gmail/api/reference/rest/v1/ImapSettings), and with a
// personal account IMAP "is always turned on" (https://support.google.com/mail/answer/7126229).
export const imapLine = (
  input: Whose & {
    readonly autoExpunge?: boolean;
    readonly enabled?: boolean;
    readonly expungeBehavior: "deleteForever";
    readonly maxFolderSize?: number;
  }
): Line => ({
  account: input.account,
  says: ({ isAmple }) => {
    const goes = isAmple
      ? "mail that a mail program deletes from the last folder it is in is gone FOR GOOD, not in the bin"
      : "mail a program deletes from its last folder is gone FOR GOOD";
    const when =
      input.enabled === false
        ? "Turn IMAP OFF (Workspace only). Where it is on,"
        : "IMAP: from now on";
    return `${when} ${goes}. ${listing(
      isAmple ? "Replaces the IMAP settings" : "Replaces the settings",
      input.enabled === undefined && "does not say whether IMAP stays on",
      input.enabled === true && "IMAP on",
      yesNo(
        input.autoExpunge,
        "gone once marked deleted",
        "gone once the program clears it out"
      ),
      given(input.maxFolderSize, (most) =>
        most === 0 ? "folders of any size" : `at most ${most} mails a folder`
      )
    )}`;
  },
});

// POP gives a program "every email you send or receive", and all of it is "even mail that's already
// been downloaded": https://support.google.com/mail/answer/7104828
const WINDOW = {
  accessWindowUnspecified: "which mail a program fetches is left open",
  allMail: "a program fetches ALL mail, old mail too",
  disabled: undefined,
  fromNowOn: "a program fetches new mail only",
} as const;

export const popLine = (
  input: Whose & {
    readonly accessWindow?: keyof typeof WINDOW;
    readonly disposition: "trash";
  }
): Line => ({
  account: input.account,
  says: () =>
    `${input.accessWindow === "disabled" ? "Turn POP OFF. Once it is on again," : "POP: from now on"} every mail a mail program fetches, sent ones too, goes to the BIN, where Gmail deletes it after 30 days. ${listing(
      "Replaces the POP settings",
      input.accessWindow === undefined
        ? "does not say whether POP stays on"
        : WINDOW[input.accessWindow]
    )}`,
});

/** The date in the mail's own header, by which Google dates it unless told otherwise. */
const datedSaid = (date: string | null, tight: number) => {
  if (date === null) {
    return tight >= 1 ? "NO DATE" : "with NO DATE of its own";
  }
  return tight >= 1
    ? "dated by its header"
    : `dated by its header ${whole(date)}`;
};

// It goes through "standard email delivery scanning and classification similar to receiving via SMTP";
// whether filters or the vacation reply act on it is not said:
// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/import
export const importLine = (
  input: Whose & {
    readonly internal_date_source?: "dateHeader" | "receivedTime";
    readonly labels?: readonly string[];
    readonly never_mark_spam?: boolean;
    readonly process_for_calendar?: boolean;
    readonly raw: string;
  }
): Line => ({
  account: input.account,
  refused: /^[A-Za-z0-9+/_\s-]+[=\s]*$/u.test(input.raw)
    ? undefined
    : "raw is not base64",
  says: ({ isAmple, most, tight }) => {
    const { bytes, date, from, subject, text, to } = headOf(input.raw);
    const arrived = tight >= 1 ? "" : " as if it had arrived";
    return `Put a mail in${arrived}${isAmple ? "; filters may forward or answer it" : " (filters may act on it)"}: ${listing(
      from === null ? "from NOBODY" : `from ${addressed(from)}`,
      to !== null && `to ${addressed(to)}`,
      subject === null ? "no subject" : `subject ${quoted(subject, most)}`,
      text === "" ? "NO readable text" : `text ${quoted(text, most)}`,
      `${bytes} bytes`,
      (input.labels ?? []).length > 0 &&
        `labels ${(input.labels ?? []).map(whole).join(", ")}`,
      input.internal_date_source === "receivedTime"
        ? "dated now"
        : datedSaid(date, tight),
      yesNo(input.never_mark_spam, "NEVER as spam", "as spam if it is"),
      yesNo(
        input.process_for_calendar,
        tight >= 1 ? "MEETINGS to calendar" : "its MEETINGS into the calendar",
        "no meetings"
      )
    )}`;
  },
});

export const watchLine = (
  input: Whose & {
    readonly labelFilterBehavior?: "exclude" | "include";
    readonly labels?: readonly string[];
    readonly topicName: string;
  }
): Line => ({
  account: input.account,
  refused:
    input.labelFilterBehavior !== undefined && (input.labels ?? []).length === 0
      ? "labelFilterBehavior needs labels"
      : undefined,
  says: ({ isAmple }) =>
    `For a week, tell whoever reads the Pub/Sub topic ${whole(input.topicName)} each time the mailbox changes${isAmple ? ": its address and that it changed, no mail" : ""}${
      (input.labels ?? []).length === 0
        ? ""
        : `. Labels: ${(input.labels ?? []).map(whole).join(", ")}`
    }${
      given(input.labelFilterBehavior, (how) =>
        how === "include" ? ", only these" : ", all but these"
      ) ?? ""
    }`,
});

// "It's up to the sender to remove you", which may "only unsubscribe you from a single mailing list":
// https://support.google.com/mail/answer/15621070, https://support.google.com/mail/answer/15433283
export const unsubscribeLine = (
  input: Whose & {
    readonly body: string;
    readonly from: string | null;
    readonly subject: string;
    readonly to: readonly string[];
  }
): Line => ({
  account: input.account,
  refused: input.to.length === 0 ? "it goes to nobody" : undefined,
  says: ({ isAmple, most }) =>
    `${isAmple ? "Ask to be taken off a mailing list of" : "Ask to leave a list of"} ${input.from === null ? "an unnamed sender" : addressed(input.from)}: mail ${input.to.map(addressed).join(", ")}, subject ${quoted(input.subject, most)}, text ${quoted(input.body, most)}. ${isAmple ? "They learn that this address is in use, and may take days" : "They learn that this address is in use"}`,
});
