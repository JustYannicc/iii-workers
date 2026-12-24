// The one-line descriptions of the member's writes, from the call's own arguments: which lesson,
// when and where, as the person reads it on the approval card. An enrolment's line says what an
// unattended one costs, since ASVZ counts it; a withdrawal's says whether ASVZ still takes it.
import { implementDescription } from "person-approval";

import {
  newPicture,
  profileChange,
  waitlistExit,
} from "./contracts/account.ts";
import {
  describeCourse,
  describeEnrol,
  describeInsuranceConfirmation,
  describeLeaveWaitlist,
  describePicture,
  describeProfileUpdate,
  describeRenewal,
  describeWithdraw,
} from "./contracts/describe.ts";
import { courseRegistration, renewal } from "./contracts/refused.ts";

const who = (account: string | undefined) =>
  `ASVZ account ${account ?? "default"}`;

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
  return Number.isNaN(at.getTime())
    ? moment
    : `${weekday.format(at)} ${clock.format(at)}`;
};

const lessonOf = (lesson: {
  readonly lesson_id: number;
  readonly place: string;
  readonly starts: string;
  readonly title: string;
}) =>
  `${lesson.title}, ${when(lesson.starts)}, ${lesson.place} (lesson ${lesson.lesson_id})`;

export const describeEnrolLive = implementDescription(
  describeEnrol,
  (input) =>
    `Enrol ${who(input.account)} in ${lessonOf(input)}; not attending counts toward a suspension`
);

/** Whether ASVZ still takes the withdrawal, from what the lesson itself says. */
const window = (cancelUntil: string | null, now: number) => {
  if (cancelUntil === null) {
    return "ASVZ does not say until when it takes a withdrawal, so this one may count toward a suspension";
  }
  return Date.parse(cancelUntil) > now
    ? `inside ASVZ's withdrawal window, which closes ${when(cancelUntil)}`
    : `past ASVZ's withdrawal window, which closed ${when(cancelUntil)}: ASVZ refuses it, and not attending counts toward a suspension`;
};

export const describeWithdrawLive = implementDescription(
  describeWithdraw,
  (input) =>
    `Withdraw ${who(input.account)} from ${lessonOf(input)}; ${window(input.cancel_until, Date.now())}`
);

export const describeProfileUpdateLive = implementDescription(
  describeProfileUpdate,
  profileChange.line
);
export const describeLeaveWaitlistLive = implementDescription(
  describeLeaveWaitlist,
  waitlistExit.line
);
export const describePictureLive = implementDescription(
  describePicture,
  newPicture.line
);
export const describeCourseLive = implementDescription(
  describeCourse,
  courseRegistration.line
);
export const describeRenewalLive = implementDescription(
  describeRenewal,
  renewal.line
);

export const describeInsuranceConfirmationLive = implementDescription(
  describeInsuranceConfirmation,
  ({ account, membership_id }) =>
    `Ask ASVZ for the health-insurer confirmation of membership ${membership_id}, for ${who(account)}`
);
