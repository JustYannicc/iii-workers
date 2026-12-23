// The lines about calendars and who they are shared with, as the person approving reads them. Whom
// a calendar is shared with or given to is never shortened.
import { quoted, whole } from "./words.ts";
import type { Line } from "./words.ts";

interface OnCalendar {
  readonly account?: string | undefined;
  readonly calendar_name: string;
}

const calendar = ({ calendar_name }: OnCalendar, most: number) =>
  `the calendar ${quoted(calendar_name, most)}`;

/** The labels a change takes off: the first by name, and how many more there are. */
const labels = ([first = "", ...more]: readonly string[], most: number) =>
  more.length === 0
    ? `the label ${quoted(first, most)}`
    : `the label ${quoted(first, most)} and ${more.length} more`;

export const updateCalendarLine = (
  input: OnCalendar & {
    readonly description?: string;
    readonly event_labels?: readonly unknown[];
    readonly labels_gone: readonly string[];
    readonly location?: string;
    readonly public_calendar: boolean;
    readonly summary?: string;
    readonly time_zone?: string;
    readonly working_hours?: unknown;
  }
): Line => ({
  account: input.account,
  says: ({ most }) => {
    const also = [
      input.description !== undefined && "description",
      input.location !== undefined && "place",
      input.time_zone !== undefined && "time zone",
      input.event_labels !== undefined && "labels",
    ].filter((each) => each !== false);
    const changes = [
      input.summary !== undefined && `call it ${quoted(input.summary, most)}`,
      input.labels_gone.length > 0 &&
        `TAKE ${labels(input.labels_gone, most)} off every event`,
      input.working_hours !== undefined && "show others new working hours",
      also.length > 0 && `change its ${also.join(", ")}`,
    ].filter((each) => each !== false);
    const seen = input.public_calendar
      ? "which is PUBLIC"
      : "for everyone who has it";
    return `Change ${calendar(input, most)}, ${seen}: ${changes.join(", ")}`;
  },
});

export const deleteCalendarLine = (input: OnCalendar): Line => ({
  account: input.account,
  says: ({ most }) =>
    `Delete ${calendar(input, most)} FOR GOOD, with every event in it, for everyone who has it`,
});

export const clearLine = (input: OnCalendar): Line => ({
  account: input.account,
  says: ({ most }) =>
    `Delete EVERY event of the account's own calendar, ${quoted(input.calendar_name, most)}, FOR GOOD, those with guests too`,
});

export const transferLine = (
  input: OnCalendar & { readonly new_owner: string; readonly owner_now: string }
): Line => ({
  account: input.account,
  says: ({ most }) =>
    `Give ${calendar(input, most)} of ${whole(input.owner_now)} to ${whole(input.new_owner)}, who then owns it`,
});

type ScopeType = "default" | "domain" | "group" | "user";

/** Whom a rule is for. */
const sharedWith = (type: string, value: string) => {
  if (type === "default") {
    return "EVERYONE on the internet";
  }
  const kinds = new Map([
    ["domain", "everyone at "],
    ["group", "the group "],
  ]);
  return `${kinds.get(type) ?? ""}${whole(value)}`;
};

/** The same from a rule's id, such as user:ada@example.com. */
const sharedByRule = (rule_id: string) => {
  const [type = "", ...value] = rule_id.split(":");
  return sharedWith(type, value.join(":"));
};

const MAY = {
  freeBusyReader: "see when it is busy",
  none: "see nothing of it",
  owner: "change all of it and share it",
  reader: "read its events",
  writer: "change its events, private ones too",
  writerWithoutPrivateAccess: "change its events",
} as const;
export type May = keyof typeof MAY;

const told = (notify = true) => (notify ? ". Google emails them" : "");

export const shareLine = (
  input: OnCalendar & {
    readonly notify?: boolean;
    readonly role: May;
    readonly scope_type: ScopeType;
    readonly scope_value?: string;
  }
): Line => ({
  account: input.account,
  says: ({ most }) =>
    `Share ${calendar(input, most)} with ${sharedWith(input.scope_type, input.scope_value ?? "")}: they may then ${MAY[input.role]}${input.scope_type === "default" ? "" : told(input.notify)}`,
});

export const updateRuleLine = (
  input: OnCalendar & {
    readonly notify?: boolean;
    readonly role: May;
    readonly role_now: May;
    readonly rule_id: string;
  }
): Line => ({
  account: input.account,
  says: ({ most }) =>
    `Change what ${sharedByRule(input.rule_id)} may do with ${calendar(input, most)}, from "${MAY[input.role_now]}" to "${MAY[input.role]}"${input.rule_id === "default" ? "" : told(input.notify)}`,
});

export const deleteRuleLine = (
  input: OnCalendar & { readonly rule_id: string }
): Line => ({
  account: input.account,
  says: ({ most }) =>
    `Stop sharing ${calendar(input, most)} with ${sharedByRule(input.rule_id)}: they can no longer open it`,
});
