// What a filter matches and does, as the person approving one reads it.
import { idAsShown } from "person-approval/line";

import { addressed, quoted, whole } from "./words.ts";
import type { Line } from "./words.ts";

export interface Matching {
  readonly exclude_chats?: boolean | null | undefined;
  readonly from?: string | null | undefined;
  readonly has_attachment?: boolean | null | undefined;
  readonly negated_query?: string | null | undefined;
  readonly query?: string | null | undefined;
  readonly size?: number | null | undefined;
  readonly size_comparison?: string | null | undefined;
  readonly subject?: string | null | undefined;
  readonly to?: string | null | undefined;
}

interface Doing {
  readonly add_labels?: readonly string[] | undefined;
  readonly archive?: boolean | undefined;
  readonly forward?: string | null | undefined;
  readonly mark_read?: boolean | undefined;
  readonly remove_labels?: readonly string[] | undefined;
  readonly star?: boolean | undefined;
}

const said = (
  what: string,
  words: string | null | undefined,
  most?: number,
  say = whole
): string | undefined => {
  if ((words ?? null) === null) {
    return;
  }
  const text = words ?? "";
  return `${what} ${most === undefined ? say(text) : quoted(text, most)}`;
};

const either = (
  value: boolean | null | undefined,
  yes: string,
  no: string
): string | undefined => {
  if ((value ?? null) === null) {
    return;
  }
  return value === true ? yes : no;
};

const joined = (parts: readonly (string | undefined)[]) =>
  parts.filter((each) => each !== undefined).join(", ");

const matchingSaid = (on: Matching, most: number) => {
  const parts = joined([
    // Whom it is about, whole: two addresses may begin the same.
    said("from", on.from, undefined, addressed),
    said("to", on.to, undefined, addressed),
    said("subject", on.subject, most),
    said("matching", on.query, most),
    said("NOT matching", on.negated_query, most),
    either(on.has_attachment, "with files", "with or without files"),
    either(on.exclude_chats, "no chats", "chats too"),
    (on.size ?? null) === null
      ? said("size", on.size_comparison)
      : `${idAsShown(on.size_comparison ?? "size")} ${on.size} bytes`,
  ]);
  return parts === "" ? "EVERY mail" : `mail ${parts}`;
};

/**
 * What Gmail's own labels do in a filter, as Google says it, Spam as a label to add aside:
 * https://developers.google.com/workspace/gmail/api/guides/filter_settings. The bin is emptied "after
 * 30 days": https://support.google.com/mail/answer/7401
 */
const ADDED = new Map([
  ["IMPORTANT", "mark it important"],
  ["SPAM", "put it in SPAM"],
  ["STARRED", "star it"],
  ["TRASH", "put it in the BIN, gone after 30 days"],
]);
const BRIEFLY_ADDED = new Map([...ADDED, ["TRASH", "BIN it for 30 days"]]);
const TAKEN = new Map([
  ["IMPORTANT", "never mark it important"],
  ["INBOX", "skip the inbox"],
  ["SPAM", "NEVER as spam"],
  ["UNREAD", "mark it read"],
]);

const labelled = (
  what: string,
  known: ReadonlyMap<string, string>,
  labels: readonly string[] = []
) => {
  const own = labels.filter((each) => !known.has(each.toUpperCase()));
  return [
    ...labels.flatMap((each) => known.get(each.toUpperCase()) ?? []),
    ...(own.length === 0 ? [] : [`${what} ${own.map(whole).join(", ")}`]),
  ];
};

/** What it does, each once: a label and a field can say the same. */
const doingSaid = (does: Doing, tight: number) =>
  joined([
    ...new Set([
      (does.forward ?? null) === null
        ? undefined
        : `FORWARD it to ${addressed(does.forward ?? "")}`,
      ...labelled(
        "put it in",
        tight >= 1 ? BRIEFLY_ADDED : ADDED,
        does.add_labels
      ),
      ...labelled("take it out of", TAKEN, does.remove_labels),
      either(does.archive, "skip the inbox", "keep it in the inbox"),
      either(does.mark_read, "mark it read", "leave it unread"),
      either(does.star, "star it", "no star"),
    ]),
  ]);

const refusedFor = (input: Doing & Matching) => {
  if (
    (input.size_comparison ?? null) !== null &&
    (input.size ?? null) === null
  ) {
    return "size_comparison needs size";
  }
  return doingSaid(input, 0) === ""
    ? "it does nothing; give at least one of forward, add_labels, remove_labels, archive, mark_read or star"
    : undefined;
};

interface Account {
  readonly account?: string | undefined;
}

export const createFilterLine = (input: Account & Doing & Matching): Line => ({
  account: input.account,
  refused: refusedFor(input),
  says: ({ most, tight }) =>
    `From now on, for ${matchingSaid(input, most)}: ${doingSaid(input, tight)}`,
});

export const deleteFilterLine = ({
  account,
  criteria,
  ...does
}: Account & Doing & { readonly criteria: Matching }): Line => ({
  account,
  says: ({ most, tight }) =>
    `Delete the filter that says, for ${matchingSaid(criteria, most)}: ${doingSaid(does, tight)}`,
});
