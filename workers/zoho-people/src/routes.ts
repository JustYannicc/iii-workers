// The capabilities that wait for another route: each refuses with NeedsAnotherRoute, naming what is
// missing and the route planned for it. When a route is built, its contract stays, `refuses` goes,
// and its handler here asks the person and then does it.
import { implement } from "iii-effect";
import { refusing } from "person-approval";

import {
  CANCEL_LEAVE_DAYS,
  CHANGE_SETTING,
  DECIDE_REQUEST,
  END_BREAK,
  NeedsAnotherRoute,
  START_BREAK,
  WITHDRAW_TIMESHEET,
  cancelLeaveDays,
  changeSetting,
  decideRequest,
  endBreak,
  startBreak,
  withdrawTimesheet,
} from "./contracts/routes.ts";

export const startBreakLive = implement(
  startBreak,
  refusing(startBreak, () => new NeedsAnotherRoute(START_BREAK))
);
export const endBreakLive = implement(
  endBreak,
  refusing(endBreak, () => new NeedsAnotherRoute(END_BREAK))
);
export const decideRequestLive = implement(
  decideRequest,
  refusing(decideRequest, () => new NeedsAnotherRoute(DECIDE_REQUEST))
);
export const withdrawTimesheetLive = implement(
  withdrawTimesheet,
  refusing(withdrawTimesheet, () => new NeedsAnotherRoute(WITHDRAW_TIMESHEET))
);
export const cancelLeaveDaysLive = implement(
  cancelLeaveDays,
  refusing(cancelLeaveDays, () => new NeedsAnotherRoute(CANCEL_LEAVE_DAYS))
);
export const changeSettingLive = implement(
  changeSetting,
  refusing(changeSetting, () => new NeedsAnotherRoute(CHANGE_SETTING))
);
