// The lines of what will ask the person once its route is built; each refuses every call today.
import {
  address,
  approvalLine,
  bare,
  exact,
  line,
  nothing,
  own,
} from "person-approval/line";

import { hoursSaid } from "./calendar-lines.ts";
import type { Hours } from "./calendar-lines.ts";
import { sized, textSaid, titleSaid, together } from "./event-parts.ts";
import { inZone, spanOf } from "./span.ts";
import type { Span } from "./span.ts";

interface OneEvent {
  readonly account?: string | undefined;
  readonly calendar_id?: string | undefined;
  readonly id: string;
}

const eventCalled = ({ calendar_id, id }: OneEvent) =>
  line`the event ${exact(id)}${calendar_id === undefined ? nothing : line` of the calendar ${exact(calendar_id)}`}`;

/** https://support.google.com/calendar/answer/37113 */
export const restoreLine = (input: OneEvent) =>
  approvalLine(
    line`Take ${eventCalled(input)} back out of the bin, for its guests too, who then answer again`,
    { account: input.account }
  );

export const proposeLine = (
  input: OneEvent & Span & { readonly comment?: string }
) => {
  const note = textSaid(own("note"), input.comment);
  return approvalLine(
    line`Propose to the organizer of ${eventCalled(input)} another time: ${spanOf(input)}${note === undefined ? nothing : line`, ${note}`}`,
    { account: input.account }
  );
};

/** https://support.google.com/calendar/answer/78739 */
export const changeOwnerLine = (
  input: OneEvent & { readonly new_owner: string }
) =>
  approvalLine(
    line`Ask ${address(input.new_owner)} to take over ${eventCalled(input)}: Google emails them, and it is theirs once they accept, within 60 days`,
    { account: input.account }
  );

export const emailGuestsLine = (
  input: OneEvent & {
    readonly body: string;
    readonly include_declined?: boolean;
    readonly subject?: string;
  }
) => {
  const subject = textSaid(own("subject"), input.subject);
  return approvalLine(
    line`Email the guests of ${eventCalled(input)}${input.include_declined === true ? own(", those who declined too") : nothing}: ${sized(input.body)}${subject === undefined ? nothing : line`, ${subject}`}`,
    { account: input.account }
  );
};

/** The page shows who the person is (https://support.google.com/calendar/answer/10729749). */
export const bookingLine = (input: {
  readonly account?: string | undefined;
  readonly availability: Hours["times"];
  readonly buffer_minutes?: number;
  readonly description?: string;
  readonly duration_minutes: number;
  readonly from?: string;
  readonly location?: string;
  readonly max_per_day?: number;
  readonly meet?: boolean;
  readonly summary: string;
  readonly time_zone?: string;
  readonly to?: string;
}) => {
  const { buffer_minutes, from, max_per_day, to } = input;
  const page = together([
    line`Make the booking page ${titleSaid(input.summary)}`,
    line`${input.duration_minutes} min each`,
    line`${hoursSaid(input.availability)}${inZone(input.time_zone)}`,
    buffer_minutes === undefined
      ? undefined
      : line`${buffer_minutes} min between`,
    max_per_day === undefined ? undefined : line`at most ${max_per_day} a day`,
    from === undefined ? undefined : line`from ${bare(from)}`,
    to === undefined ? undefined : line`until ${bare(to)}`,
    textSaid(own("place"), input.location),
    textSaid(own("description"), input.description),
    input.meet === true ? own("Meet links") : undefined,
  ]);
  return approvalLine(
    line`${page ?? nothing}: whoever has its link sees the person's name, photo and free times, and can book`,
    { account: input.account }
  );
};

export const subscribeLine = (input: {
  readonly account?: string | undefined;
  readonly color?: string;
  readonly summary_override?: string;
  readonly url: string;
}) => {
  const { color, summary_override } = input;
  const subscribed = together([
    line`Have Google fetch the calendar at ${address(input.url)} from now on`,
    summary_override === undefined
      ? undefined
      : line`called ${titleSaid(summary_override)}`,
    color === undefined ? undefined : line`colour ${bare(color)}`,
  ]);
  return approvalLine(
    line`${subscribed ?? nothing}: whoever runs that address sees it`,
    { account: input.account }
  );
};
