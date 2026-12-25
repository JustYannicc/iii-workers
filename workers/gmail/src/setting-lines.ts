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

/** Milliseconds since 1970 as a time; what is none, as it is written. */
const timeSaid = (ms: string) => {
  const at = new Date(Number(ms));
  return /^\d+$/u.test(ms) && !Number.isNaN(at.getTime())
    ? at.toISOString()
    : whole(ms);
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
  refused:
    input.enableAutoReply === true &&
    [
      input.responseSubject,
      input.responseBodyPlainText,
      input.responseBodyHtml,
    ].every((text) => (text ?? "") === "")
      ? "a vacation reply needs a subject or a text"
      : undefined,
  says: ({ isAmple, most }) =>
    `${
      input.enableAutoReply === true
        ? "Answer whoever writes, by itself"
        : "Set the vacation reply, turned OFF"
    }: ${listing(
      textSaid("subject", input.responseSubject, most),
      textSaid("text", input.responseBodyPlainText, most),
      textSaid("HTML", input.responseBodyHtml, most),
      yesNo(input.restrictToContacts, "only contacts", "not only contacts"),
      yesNo(input.restrictToDomain, "only the own domain", "any domain"),
      given(input.startTime, (at) => `from ${timeSaid(at)}`),
      given(input.endTime, (at) => `until ${timeSaid(at)}`)
    )}. ${isAmple ? "It replaces the whole vacation reply set now" : "Replaces the old"}`,
});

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
  says: ({ most }) =>
    `For mail sent from ${addressed(input.sendAsEmail)}: ${listing(
      given(input.replyToAddress, (to) =>
        to === "" ? "answers go to it again" : `ANSWERS GO TO ${addressed(to)}`
      ),
      given(input.displayName, (name) => `name ${whole(name)}`),
      textSaid("signature", input.signature, most),
      input.isDefault === true && "send from it unless told otherwise",
      yesNo(input.treatAsAlias, "an alias", "not an alias")
    )}`,
});

export const imapLine = (
  input: Whose & {
    readonly autoExpunge?: boolean;
    readonly enabled?: boolean;
    readonly expungeBehavior: "deleteForever";
    readonly maxFolderSize?: number;
  }
): Line => ({
  account: input.account,
  says: () =>
    `IMAP: from now on mail deleted in a mail program is gone FOR GOOD, not in the bin. ${listing(
      "Replaces the IMAP settings",
      yesNo(input.enabled, "IMAP on", "IMAP off"),
      yesNo(input.autoExpunge, "at once", "when the program says so"),
      given(input.maxFolderSize, (most) =>
        most === 0 ? "folders of any size" : `at most ${most} mails a folder`
      )
    )}`,
});

const WINDOW = {
  accessWindowUnspecified: "which mail it fetches not said",
  allMail: "ALL mail",
  disabled: "POP off",
  fromNowOn: "new mail only",
} as const;

export const popLine = (
  input: Whose & {
    readonly accessWindow?: keyof typeof WINDOW;
    readonly disposition: "trash";
  }
): Line => ({
  account: input.account,
  says: () =>
    `POP: from now on every mail a mail program fetches goes to the BIN, where Gmail deletes it after 30 days. ${listing(
      "Replaces the POP settings",
      given(input.accessWindow, (window) => WINDOW[window])
    )}`,
});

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
  says: ({ isAmple, most }) => {
    const { bytes, date, from, subject, text, to } = headOf(input.raw);
    return `Put a mail in as if it had arrived${isAmple ? "; filters may forward or answer it" : " (filters act on it)"}: ${listing(
      from === null ? "from NOBODY" : `from ${addressed(from)}`,
      to !== null && `to ${addressed(to)}`,
      subject === null ? "no subject" : `subject ${quoted(subject, most)}`,
      text === "" ? "NO readable text" : `text ${quoted(text, most)}`,
      `${bytes} bytes`,
      given(input.labels, (names) => `labels ${names.map(whole).join(", ")}`),
      given(input.internal_date_source, (source) =>
        source === "receivedTime"
          ? "dated now"
          : `dated ${date === null ? "as it says" : whole(date)}`
      ),
      yesNo(input.never_mark_spam, "NEVER as spam", "as spam if it is"),
      yesNo(
        input.process_for_calendar,
        "its MEETINGS into the calendar",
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
      given(
        input.labels,
        (names) => `. Labels: ${names.map(whole).join(", ")}`
      ) ?? ""
    }${
      given(input.labelFilterBehavior, (how) =>
        how === "include" ? ", only these" : ", all but these"
      ) ?? ""
    }`,
});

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
  says: ({ most }) =>
    `Unsubscribe from mail of ${input.from === null ? "an unnamed sender" : addressed(input.from)}: mail ${input.to.map(addressed).join(", ")}, subject ${quoted(input.subject, most)}, text ${quoted(input.body, most)}. They learn that this address reads it`,
});
