// The lines about calendars and who they are shared with, as the person approving reads them. What a
// calendar is called, whom it is shared with and which labels it loses are never shortened.
import { textSaid } from "./event-parts.ts";
import { calendarCalled } from "./whose.ts";
import { quoted, whole } from "./words.ts";
import type { Line } from "./words.ts";

interface OnCalendar {
  readonly account?: string | undefined;
  readonly calendar_id?: string | undefined;
  readonly calendar_name: string;
}

const calendar = ({ calendar_id, calendar_name }: OnCalendar) =>
  `the calendar ${calendarCalled(calendar_name, calendar_id)}`;

/** Every label a change takes off, whole; null when Google does not say which there are. */
const labelsLost = (labels: readonly string[] | null) => {
  if (labels === null) {
    return "TAKE labels Google does not name off every event";
  }
  return labels.length === 0
    ? undefined
    : `TAKE the label${labels.length === 1 ? "" : "s"} ${labels.map(whole).join(", ")} off every event`;
};

interface Label {
  readonly color: string;
  readonly id?: string;
  readonly name?: string;
}

const labelsThen = (labels: readonly Label[] | undefined, most: number) => {
  if (labels === undefined) {
    return;
  }
  const names = labels.map(({ color, id, name }) =>
    [id === undefined && "new", name, color]
      .filter((each) => each !== false && each !== undefined)
      .join(" ")
  );
  const count = names.length === 1 ? "1 label" : `${names.length} labels`;
  return names.length === 0
    ? "NO labels"
    : `then ${count}, ${quoted(names.join(", "), most)}`;
};

export interface Hours {
  readonly enabled: boolean;
  readonly times: readonly {
    readonly day: string;
    readonly end_minute: number;
    readonly start_minute: number;
  }[];
}

const clock = (minute: number) =>
  `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

/** Hours of the week, days with the same ones together. */
export const hoursSaid = (times: Hours["times"]) => {
  const days = new Map<string, string[]>();
  for (const { day, end_minute, start_minute } of times) {
    const span = `${clock(start_minute)}-${clock(end_minute)}`;
    days.set(span, [...(days.get(span) ?? []), day.slice(0, 3)]);
  }
  return [...days]
    .map(([span, names]) => `${names.join(" ")} ${span}`)
    .join(", ");
};

/** The working hours others are shown, or that they are off, which keeps the times. */
const hoursThen = (hours: Hours | undefined) => {
  if (hours === undefined) {
    return;
  }
  const said = hours.times.length === 0 ? "none" : hoursSaid(hours.times);
  return hours.enabled
    ? `show others the working hours ${said}`
    : `working hours OFF, kept as ${said}`;
};

export const updateCalendarLine = (
  input: OnCalendar & {
    readonly description?: string;
    readonly event_labels?: readonly Label[];
    readonly labels_gone: readonly string[] | null;
    readonly location?: string;
    readonly public_calendar: boolean;
    readonly summary?: string;
    readonly time_zone?: string;
    readonly working_hours?: Hours;
  }
): Line => ({
  account: input.account,
  says: ({ most }) => {
    const changes = [
      input.summary === undefined
        ? undefined
        : `call it ${whole(input.summary)}`,
      labelsLost(input.labels_gone),
      labelsThen(input.event_labels, most),
      hoursThen(input.working_hours),
      textSaid("description", input.description, most),
      textSaid("place", input.location, most),
      input.time_zone === undefined
        ? undefined
        : `time zone ${input.time_zone}`,
    ].filter((each) => each !== undefined);
    const seen = input.public_calendar
      ? "which is PUBLIC"
      : "for everyone who has it";
    return `Change ${calendar(input)}, ${seen}: ${changes.join(", ")}`;
  },
  tooLong: "Too many changes to show at once",
});

export const deleteCalendarLine = (input: OnCalendar): Line => ({
  account: input.account,
  says: () =>
    `Delete ${calendar(input)} FOR GOOD, with every event in it, for everyone who has it`,
});

export const clearLine = (input: OnCalendar): Line => ({
  account: input.account,
  says: () =>
    `Delete EVERY event of the account's own calendar, ${whole(input.calendar_name)}, FOR GOOD, those with guests too`,
});

export const transferLine = (
  input: OnCalendar & { readonly new_owner: string; readonly owner_now: string }
): Line => ({
  account: input.account,
  says: () =>
    `Give ${calendar(input)}, owned by ${whole(input.owner_now)}, to ${whole(input.new_owner)}, who then owns it`,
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

/** Whether Google mails whom a rule is for; everyone on the internet it cannot. */
const told = (notify: boolean | undefined, isEveryone: boolean) => {
  if (notify === false) {
    return ". Google mails nobody";
  }
  if (isEveryone) {
    return notify === undefined ? "" : ". Google is told to mail them";
  }
  return ". Google emails them";
};

export const shareLine = (
  input: OnCalendar & {
    readonly notify?: boolean;
    readonly role: May;
    readonly scope_type: ScopeType;
    readonly scope_value?: string;
  }
): Line => ({
  account: input.account,
  says: () =>
    `Share ${calendar(input)} with ${sharedWith(input.scope_type, input.scope_value ?? "")}: they may then ${MAY[input.role]}${told(input.notify, input.scope_type === "default")}`,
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
  says: () =>
    `Change what ${sharedByRule(input.rule_id)} may do with ${calendar(input)}, from "${MAY[input.role_now]}" to "${MAY[input.role]}"${told(input.notify, input.rule_id === "default")}`,
});

export const deleteRuleLine = (
  input: OnCalendar & { readonly rule_id: string }
): Line => ({
  account: input.account,
  says: () =>
    `Stop sharing ${calendar(input)} with ${sharedByRule(input.rule_id)}: they can no longer open it`,
});
