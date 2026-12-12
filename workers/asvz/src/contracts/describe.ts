// What a person or a rule reading the approval card sees for each of the member's free writes: one
// line saying what the call does, for which account. approval-gate calls these; they change
// nothing.
import { describeContract } from "person-approval/contract";

import {
  leaveWaitlist,
  requestInsuranceConfirmation,
  updateProfile,
} from "./account.ts";
import { enrol, withdraw } from "./member.ts";

export const describeEnrol = describeContract(enrol);
export const describeWithdraw = describeContract(withdraw);
export const describeProfileUpdate = describeContract(updateProfile);
export const describeLeaveWaitlist = describeContract(leaveWaitlist);
export const describeInsuranceConfirmation = describeContract(
  requestInsuranceConfirmation
);
