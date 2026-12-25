// The lines about calendars themselves, as the person approving reads them. What a calendar is called
// and which labels it loses are never shortened. Who it is shared with: sharing-lines.ts.
import {
  address,
  approvalLine,
  bare,
  exact,
  exactList,
  joined,
  line,
  nothing,
  own,
  shorter,
} from "person-approval/line";
import type { Said } from "person-approval/line";

import { textSaid, together } from "./event-parts.ts";
import { zoneCalled } from "./span.ts";
import { calendarCalled } from "./whose.ts";

export interface OnCalendar {
  readonly account?: string | undefined;
  readonly calendar_id?: string | undefined;
  readonly calendar_name: string;
}

export const calendar = ({ calendar_id, calendar_name }: OnCalendar) =>
  line`the calendar ${calendarCalled(calendar_name, calendar_id)}`;

/** Every label a change takes off, whole; null when Google does not say which there are. */
const labelsLost = (labels: readonly string[] | null) => {
  if (labels === null) {
    return own("TAKE labels Google does not name off every event");
  }
  return labels.length === 0
    ? undefined
    : line`TAKE the label${labels.length === 1 ? nothing : own("s")} ${exactList(labels)} off every event`;
};

interface Label {
  readonly color?: string;
  readonly id?: string;
  readonly name?: string;
  readonly name_now?: string | null;
}

const labelCalled = (name: string | null | undefined) =>
  name === undefined || name === null ? own("one without a name") : exact(name);

/** The labels it has from then on: those that stay by their number, any other whole. */
const labelsThen = (labels: readonly Label[] | undefined) => {
  if (labels === undefined) {
    return;
  }
  if (labels.length === 0) {
    return own("NO labels");
  }
  const names = labels.flatMap(({ color, id, name, name_now }) => {
    if (color === undefined) {
      return [];
    }
    const then = line`${labelCalled(name)} ${bare(color)}`;
    return [
      id === undefined
        ? line`new ${then}`
        : line`${labelCalled(name_now)} becomes ${then}`,
    ];
  });
  const stay = labels.length - names.length;
  const staying = line`${stay} as ${stay === 1 ? own("it is") : own("they are")}`;
  return line`labels then: ${joined([...(stay === 0 ? [] : [staying]), ...names])}`;
};

const DAYS = {
  friday: own("fri"),
  monday: own("mon"),
  saturday: own("sat"),
  sunday: own("sun"),
  thursday: own("thu"),
  tuesday: own("tue"),
  wednesday: own("wed"),
};

export interface Hours {
  readonly enabled: boolean;
  readonly times: readonly {
    readonly day: keyof typeof DAYS;
    readonly end_minute: number;
    readonly start_minute: number;
  }[];
}

const clock = (minute: number) =>
  `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

/** Hours of the week, days with the same ones together. */
export const hoursSaid = (times: Hours["times"]) => {
  const days = new Map<string, Said[]>();
  for (const { day, end_minute, start_minute } of times) {
    const span = `${clock(start_minute)}-${clock(end_minute)}`;
    days.set(span, [...(days.get(span) ?? []), DAYS[day]]);
  }
  return joined(
    [...days].map(
      ([span, names]) => line`${joined(names, own(" "))} ${bare(span)}`
    )
  );
};

/** The working hours others are shown, or that they are off, which keeps the times. */
const hoursThen = (hours: Hours | undefined) => {
  if (hours === undefined) {
    return;
  }
  const said = hoursSaid(hours.times);
  return hours.enabled
    ? line`show others the working hours ${said}`
    : line`working hours OFF, kept as ${said}`;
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
) => {
  const { summary, time_zone } = input;
  const changes = together([
    summary === undefined ? undefined : line`call it ${exact(summary)}`,
    labelsLost(input.labels_gone),
    labelsThen(input.event_labels),
    hoursThen(input.working_hours),
    textSaid(own("description"), input.description),
    textSaid(own("place"), input.location),
    time_zone === undefined
      ? undefined
      : line`time zone ${time_zone === null ? own("NONE") : zoneCalled(time_zone)}`,
  ]);
  const seen = input.public_calendar
    ? own("which is PUBLIC")
    : own("for everyone who has it");
  return approvalLine(
    line`Change ${calendar(input)}, ${seen}: ${changes ?? nothing}`,
    { account: input.account }
  );
};

interface OneOfMany extends OnCalendar {
  readonly called_so_now?: number;
}

/** The calendar, and that others in the list are called the same: its id tells it from them. */
const oneOf = (input: OneOfMany) =>
  input.called_so_now === undefined
    ? calendar(input)
    : line`${calendar(input)}, one of ${input.called_so_now} called that`;

export const deleteCalendarLine = (input: OneOfMany) =>
  approvalLine(
    line`Delete ${oneOf(input)}${input.called_so_now === undefined ? nothing : own(",")} FOR GOOD, with every event in it, for everyone who has it`,
    { account: input.account }
  );

/**
 * Google's help says of one the person unsubscribed from that they "won't be able to find it again"
 * unless it is shared with them anew (https://support.google.com/calendar/answer/37188). A calendar
 * everyone may see can be added again, but nobody can tell from the call.
 */
export const removeFromListLine = (
  input: Omit<OnCalendar, "calendar_name"> & { readonly name_now: string }
) => {
  const which = calendar({ ...input, calendar_name: input.name_now });
  return approvalLine(
    shorter(
      line`Take ${which} off the account's list, maybe FOR GOOD: the account may not find it again unless its owner shares it anew. Hiding it can be undone`,
      line`Take ${which} off the list, maybe FOR GOOD: its owner may have to share it anew`
    ),
    { account: input.account }
  );
};

export const clearLine = (
  input: OnCalendar & { readonly address_now: string }
) =>
  approvalLine(
    line`Delete EVERY event of the account's primary calendar, ${exact(input.calendar_name)} of ${address(input.address_now)}, FOR GOOD, those with guests too`,
    { account: input.account }
  );

/**
 * Only a calendar's one owner can delete it
 * (https://developers.google.com/workspace/calendar/docs/release-notes).
 */
export const transferLine = (
  input: OneOfMany & { readonly new_owner: string; readonly owner_now: string }
) =>
  approvalLine(
    line`Give ${oneOf(input)}, owned by ${address(input.owner_now)}, to ${address(input.new_owner)}, who then owns it and alone can delete it`,
    { account: input.account }
  );
