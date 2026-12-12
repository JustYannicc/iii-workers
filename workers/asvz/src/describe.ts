// The one-line descriptions of the member's free writes, from the call's own arguments. An
// enrolment's line says what an unattended one costs, since ASVZ counts it.
import { implementDescription } from "person-approval";

import {
  describeEnrol,
  describeInsuranceConfirmation,
  describeLeaveWaitlist,
  describeProfileUpdate,
  describeWithdraw,
} from "./contracts/describe.ts";

const who = (account: string | undefined) =>
  `ASVZ account ${account ?? "default"}`;

export const describeEnrolLive = implementDescription(
  describeEnrol,
  ({ account, lesson_id }) =>
    `Enrol ${who(account)} in lesson ${lesson_id} (schalter.asvz.ch/tn/lessons/${lesson_id}); not attending counts toward a suspension`
);

export const describeWithdrawLive = implementDescription(
  describeWithdraw,
  ({ account, lesson_id }) =>
    `Withdraw ${who(account)} from lesson ${lesson_id} (schalter.asvz.ch/tn/lessons/${lesson_id})`
);

export const describeProfileUpdateLive = implementDescription(
  describeProfileUpdate,
  ({ account, changes }) =>
    `Change ${Object.keys(changes).join(", ")} in the profile of ${who(account)}`
);

export const describeLeaveWaitlistLive = implementDescription(
  describeLeaveWaitlist,
  ({ account, registration_id }) =>
    `Take ${who(account)} off the course waitlist entry ${registration_id}`
);

export const describeInsuranceConfirmationLive = implementDescription(
  describeInsuranceConfirmation,
  ({ account, membership_id }) =>
    `Ask ASVZ for the health-insurer confirmation of membership ${membership_id}, for ${who(account)}`
);
