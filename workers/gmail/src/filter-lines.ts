// What a filter matches and does, as the person approving one reads it.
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
      : `${on.size_comparison ?? "size"} ${on.size} bytes`,
  ]);
  return parts === "" ? "EVERY mail" : `mail ${parts}`;
};

const labelled = (what: string, labels: readonly string[] | undefined) =>
  labels === undefined || labels.length === 0
    ? undefined
    : `${what} ${labels.map(whole).join(", ")}`;

const doingSaid = (does: Doing) =>
  joined([
    (does.forward ?? null) === null
      ? undefined
      : `FORWARD it to ${addressed(does.forward ?? "")}`,
    labelled("put it in", does.add_labels),
    labelled("take it out of", does.remove_labels),
    either(does.archive, "skip the inbox", "keep it in the inbox"),
    either(does.mark_read, "mark it read", "leave it unread"),
    either(does.star, "star it", "no star"),
  ]);

interface Account {
  readonly account?: string | undefined;
}

export const createFilterLine = (input: Account & Doing & Matching): Line => ({
  account: input.account,
  refused:
    (input.size_comparison ?? null) !== null && (input.size ?? null) === null
      ? "size_comparison needs size"
      : undefined,
  says: ({ most }) =>
    `From now on, for ${matchingSaid(input, most)}: ${doingSaid(input)}`,
});

export const deleteFilterLine = ({
  account,
  criteria,
  ...does
}: Account & Doing & { readonly criteria: Matching }): Line => ({
  account,
  says: ({ most }) =>
    `Delete the filter that says, for ${matchingSaid(criteria, most)}: ${doingSaid(does)}`,
});
