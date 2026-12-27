// The lines a person approves for a place in a lesson: which lesson, when and where. An enrolment's
// says what an unattended one costs, since ASVZ counts it, and that ASVZ forbids booking by bots; a
// withdrawal's whether ASVZ still takes it.
import { approvalLine, cutName, exact, line, own } from "person-approval/line";

interface OnLesson {
  readonly account?: string | undefined;
  readonly lesson_id: number;
  readonly place: string;
  readonly starts: string;
  readonly title: string;
}

// A moment as the person reads it, in ASVZ's own time zone: "Tue 15 Dec 2026, 08:00".
const clock = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Europe/Zurich",
});
const weekday = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Zurich",
  weekday: "short",
});

/** A moment for the line; as given when it is not one. */
const when = (moment: string) => {
  const at = new Date(moment);
  return exact(
    Number.isNaN(at.getTime())
      ? moment
      : `${weekday.format(at)} ${clock.format(at)}`
  );
};

const lessonOf = ({ place, starts, title }: OnLesson) =>
  line`the ASVZ lesson ${cutName(title)}, ${when(starts)}, at ${cutName(place)}`;

export const enrolLine = (input: OnLesson) =>
  approvalLine(
    line`Enrol in ${lessonOf(input)}. Not attending counts toward a suspension. ASVZ forbids booking by bots and can suspend for it`,
    { account: input.account, id: input.lesson_id }
  );

/** Whether ASVZ still takes the withdrawal, from what the lesson itself says. */
const window = (cancelUntil: string | null) => {
  if (cancelUntil === null) {
    return own(
      "ASVZ does not say until when it takes a withdrawal, so this one may count toward a suspension"
    );
  }
  return Date.parse(cancelUntil) > Date.now()
    ? line`ASVZ takes withdrawals until ${when(cancelUntil)}`
    : line`ASVZ took withdrawals until ${when(cancelUntil)}: it refuses this one, and not attending counts toward a suspension`;
};

export const withdrawLine = (
  input: OnLesson & { readonly cancel_until: string | null }
) =>
  approvalLine(
    line`Withdraw from ${lessonOf(input)}. ${window(input.cancel_until)}`,
    { account: input.account, id: input.lesson_id }
  );
