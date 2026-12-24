// What a person or a rule reading the approval card sees for each of the member's writes: one
// line saying what the call does, for which account. approval-gate calls these; they change
// nothing.
import { describeContract } from "person-approval/contract";

import {
  leaveWaitlist,
  newPicture,
  profileChange,
  waitlistExit,
  profilePicture,
  requestInsuranceConfirmation,
  updateProfile,
} from "./account.ts";
import { enrol, withdraw } from "./member.ts";
import {
  courseRegistration,
  registerForCourse,
  renewal,
  renewMembership,
} from "./refused.ts";

export const describeEnrol = describeContract(enrol);
export const describeWithdraw = describeContract(withdraw);
export const describeProfileUpdate = describeContract({
  ...updateProfile,
  input: profileChange.described,
});
export const describeLeaveWaitlist = describeContract({
  ...leaveWaitlist,
  input: waitlistExit.described,
});
export const describeInsuranceConfirmation = describeContract(
  requestInsuranceConfirmation
);
export const describePicture = describeContract({
  ...profilePicture,
  input: newPicture.described,
});
export const describeCourse = describeContract({
  ...registerForCourse,
  input: courseRegistration.described,
});
export const describeRenewal = describeContract({
  ...renewMembership,
  input: renewal.described,
});
