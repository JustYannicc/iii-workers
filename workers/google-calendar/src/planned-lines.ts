// The lines of what will ask the person once its route is built; each refuses every call today.
import { hoursSaid } from "./calendar-lines.ts";
import type { Hours } from "./calendar-lines.ts";
import { textSaid } from "./event-parts.ts";
import { inZone, spanOf } from "./span.ts";
import type { Span } from "./span.ts";
import { plainly, quoted, whole } from "./words.ts";
import type { Line } from "./words.ts";

interface OneEvent {
  readonly account?: string | undefined;
  readonly calendar_id?: string | undefined;
  readonly id: string;
}

const eventCalled = ({ calendar_id, id }: OneEvent) =>
  `the event ${whole(id)}${calendar_id === undefined ? "" : ` of the calendar ${whole(calendar_id)}`}`;

const joined = (parts: readonly (string | undefined)[]) =>
  parts.filter((each) => each !== undefined).join(", ");

export const restoreLine = (input: OneEvent): Line => ({
  account: input.account,
  says: () =>
    // https://support.google.com/calendar/answer/37113
    `Take ${eventCalled(input)} back out of the bin, for its guests too, who then answer again`,
});

export const proposeLine = (
  input: OneEvent & Span & { readonly comment?: string }
): Line => ({
  account: input.account,
  says: ({ most }) =>
    joined([
      `Propose to the organizer of ${eventCalled(input)} another time: ${plainly(spanOf(input))}`,
      textSaid("note", input.comment, most),
    ]),
});

export const changeOwnerLine = (
  input: OneEvent & { readonly new_owner: string }
): Line => ({
  account: input.account,
  says: () =>
    // https://support.google.com/calendar/answer/78739
    `Ask ${whole(input.new_owner)} to take over ${eventCalled(input)}: Google emails them, and it is theirs once they accept, within 60 days`,
});

export const emailGuestsLine = (
  input: OneEvent & {
    readonly body: string;
    readonly include_declined?: boolean;
    readonly subject?: string;
  }
): Line => ({
  account: input.account,
  says: ({ most }) =>
    joined([
      `Email the guests of ${eventCalled(input)}${input.include_declined === true ? ", those who declined too" : ""}: ${quoted(input.body, most)}`,
      textSaid("subject", input.subject, most),
    ]),
});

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
}): Line => ({
  account: input.account,
  says: ({ most }) =>
    `${joined([
      `Make the booking page ${quoted(input.summary, most)}`,
      `${input.duration_minutes} min each`,
      `${hoursSaid(input.availability)}${plainly(inZone(input.time_zone))}`,
      input.buffer_minutes === undefined
        ? undefined
        : `${input.buffer_minutes} min between`,
      input.max_per_day === undefined
        ? undefined
        : `at most ${input.max_per_day} a day`,
      input.from === undefined ? undefined : `from ${input.from}`,
      input.to === undefined ? undefined : `until ${input.to}`,
      textSaid("place", input.location, most),
      textSaid("description", input.description, most),
      input.meet === true ? "Meet links" : undefined,
    ])}: whoever has its link sees the person's name, photo and free times, and can book`,
});

export const subscribeLine = (input: {
  readonly account?: string | undefined;
  readonly color?: string;
  readonly summary_override?: string;
  readonly url: string;
}): Line => ({
  account: input.account,
  says: ({ most }) =>
    `${joined([
      `Have Google fetch the calendar at ${whole(input.url)} from now on`,
      input.summary_override === undefined
        ? undefined
        : `called ${quoted(input.summary_override, most)}`,
      input.color === undefined ? undefined : `colour ${input.color}`,
    ])}: whoever runs that address sees it`,
});
