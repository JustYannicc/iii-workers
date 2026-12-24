// The lines about calendars themselves, as the person approving reads them. What a calendar is called
// and which labels it loses are never shortened. Who it is shared with: sharing-lines.ts.
import { textSaid } from "./event-parts.ts";
import { calendarCalled } from "./whose.ts";
import { plainly, whole } from "./words.ts";
import type { Line } from "./words.ts";

export interface OnCalendar {
  readonly account?: string | undefined;
  readonly calendar_id?: string | undefined;
  readonly calendar_name: string;
}

export const calendar = ({ calendar_id, calendar_name }: OnCalendar) =>
  `the calendar ${plainly(calendarCalled(calendar_name, calendar_id))}`;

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
  readonly color?: string;
  readonly id?: string;
  readonly name?: string;
  readonly name_now?: string | null;
}

/** The labels it has from then on: those that stay by their number, any other whole. */
const labelsThen = (labels: readonly Label[] | undefined) => {
  if (labels === undefined) {
    return;
  }
  if (labels.length === 0) {
    return "NO labels";
  }
  const names = labels.flatMap(({ color, id, name, name_now = null }) => {
    if (color === undefined) {
      return [];
    }
    const then = `${name === undefined ? "one without a name" : whole(name)} ${color}`;
    const was = name_now === null ? "one without a name" : whole(name_now);
    return [id === undefined ? `new ${then}` : `${was} becomes ${then}`];
  });
  const stay = labels.length - names.length;
  const said = [
    ...(stay === 0 ? [] : [`${stay} as ${stay === 1 ? "it is" : "they are"}`]),
    ...names,
  ];
  return `labels then: ${said.join(", ")}`;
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
    readonly time_zone?: string | null;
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
      labelsThen(input.event_labels),
      hoursThen(input.working_hours),
      textSaid("description", input.description, most),
      textSaid("place", input.location, most),
      input.time_zone === undefined
        ? undefined
        : `time zone ${input.time_zone ?? "NONE"}`,
    ].filter((each) => each !== undefined);
    const seen = input.public_calendar
      ? "which is PUBLIC"
      : "for everyone who has it";
    return `Change ${calendar(input)}, ${seen}: ${changes.join(", ")}`;
  },
  tooLong: "Too many changes to show at once",
});

interface OneOfMany extends OnCalendar {
  readonly called_so_now?: number;
}

/** The calendar, and that others in the list are called the same: its id tells it from them. */
const oneOf = (input: OneOfMany) =>
  input.called_so_now === undefined
    ? calendar(input)
    : `${calendar(input)}, one of ${input.called_so_now} called that`;

export const deleteCalendarLine = (input: OneOfMany): Line => ({
  account: input.account,
  says: () =>
    `Delete ${oneOf(input)}${input.called_so_now === undefined ? "" : ","} FOR GOOD, with every event in it, for everyone who has it`,
});

/**
 * Google's help says of one the person unsubscribed from that they "won't be able to find it again"
 * unless it is shared with them anew (https://support.google.com/calendar/answer/37188). A calendar
 * everyone may see can be added again, but nobody can tell from the call.
 */
export const removeFromListLine = (
  input: Omit<OnCalendar, "calendar_name"> & { readonly name_now: string }
): Line => ({
  account: input.account,
  says: ({ isAmple }) => {
    const which = calendar({ ...input, calendar_name: input.name_now });
    return isAmple
      ? `Take ${which} off the account's list, maybe FOR GOOD: the account may not find it again unless its owner shares it anew. Hiding it can be undone`
      : `Take ${which} off the list, maybe FOR GOOD: its owner may have to share it anew`;
  },
});

export const clearLine = (
  input: OnCalendar & { readonly address_now: string }
): Line => ({
  account: input.account,
  says: () =>
    `Delete EVERY event of the account's primary calendar, ${whole(input.calendar_name)} of ${whole(input.address_now)}, FOR GOOD, those with guests too`,
});

export const transferLine = (
  input: OneOfMany & { readonly new_owner: string; readonly owner_now: string }
): Line => ({
  account: input.account,
  says: () =>
    // Only a calendar's one owner can delete it
    // (https://developers.google.com/workspace/calendar/docs/release-notes).
    `Give ${oneOf(input)}, owned by ${whole(input.owner_now)}, to ${whole(input.new_owner)}, who then owns it and alone can delete it`,
});
