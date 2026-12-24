// The one-line descriptions of the member's writes, from the call's own arguments, as the person
// reads them on the approval card.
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
import { enrolment, withdrawal } from "./contracts/member.ts";
import { courseRegistration, renewal } from "./contracts/refused.ts";

const who = (account: string | undefined) =>
  `ASVZ account ${account ?? "default"}`;

export const describeEnrolLive = implementDescription(
  describeEnrol,
  enrolment.line
);
export const describeWithdrawLive = implementDescription(
  describeWithdraw,
  withdrawal.line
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
