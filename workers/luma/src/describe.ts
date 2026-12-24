// What a person reads on approval-gate's card when an agent asks to act on luma.com for them. The
// lines are in src/site-lines.ts; the contracts hold each call to its own.
import { implementDescription } from "person-approval";

import {
  describeAccountSettings,
  describeBuy,
  describeCancel,
  describeCheckIn,
  describeFollow,
  describeRegister,
  describeUnfollow,
  settingsChange,
} from "./contracts.ts";
import {
  registering,
  buying,
  cancelling,
  following,
  unfollowing,
  checkingIn,
} from "./contracts/routes.ts";

export const describeRegisterLive = implementDescription(
  describeRegister,
  registering.line
);
export const describeBuyLive = implementDescription(describeBuy, buying.line);
export const describeCancelLive = implementDescription(
  describeCancel,
  cancelling.line
);
export const describeFollowLive = implementDescription(
  describeFollow,
  following.line
);
export const describeUnfollowLive = implementDescription(
  describeUnfollow,
  unfollowing.line
);
export const describeCheckInLive = implementDescription(
  describeCheckIn,
  checkingIn.line
);
export const describeAccountSettingsLive = implementDescription(
  describeAccountSettings,
  settingsChange.line
);
