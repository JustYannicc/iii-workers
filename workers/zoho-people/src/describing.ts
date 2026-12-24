// The lines approval-gate shows beside a held call: one function for each that asks or would ask.
// Each line is written beside its contract.
import { implementDescription } from "person-approval";

import * as contracts from "./contracts.ts";

export const describeAddAttendanceLive = implementDescription(
  contracts.describeAddAttendance,
  contracts.describeAddAttendance.line
);
export const describeCancelCompOffLive = implementDescription(
  contracts.describeCancelCompOff,
  contracts.describeCancelCompOff.line
);
export const describeCancelGrantLive = implementDescription(
  contracts.describeCancelGrant,
  contracts.describeCancelGrant.line
);
export const describeCancelLeaveLive = implementDescription(
  contracts.describeCancelLeave,
  contracts.describeCancelLeave.line
);
export const describeCancelLeaveDaysLive = implementDescription(
  contracts.describeCancelLeaveDays,
  contracts.describeCancelLeaveDays.line
);
export const describeCancelOnDutyLive = implementDescription(
  contracts.describeCancelOnDuty,
  contracts.describeCancelOnDuty.line
);
export const describeCancelPermissionLive = implementDescription(
  contracts.describeCancelPermission,
  contracts.describeCancelPermission.line
);
export const describeCancelRemoteWorkLive = implementDescription(
  contracts.describeCancelRemoteWork,
  contracts.describeCancelRemoteWork.line
);
export const describeChangeSettingLive = implementDescription(
  contracts.describeChangeSetting,
  contracts.describeChangeSetting.line
);
export const describeCheckInLive = implementDescription(
  contracts.describeCheckIn,
  contracts.describeCheckIn.line
);
export const describeCheckOutLive = implementDescription(
  contracts.describeCheckOut,
  contracts.describeCheckOut.line
);
export const describeCreateCompOffLive = implementDescription(
  contracts.describeCreateCompOff,
  contracts.describeCreateCompOff.line
);
export const describeCreateForLive = implementDescription(
  contracts.describeCreateFor,
  contracts.describeCreateFor.line
);
export const describeCreateGrantLive = implementDescription(
  contracts.describeCreateGrant,
  contracts.describeCreateGrant.line
);
export const describeCreateLeaveLive = implementDescription(
  contracts.describeCreateLeave,
  contracts.describeCreateLeave.line
);
export const describeCreateOnDutyLive = implementDescription(
  contracts.describeCreateOnDuty,
  contracts.describeCreateOnDuty.line
);
export const describeCreatePermissionLive = implementDescription(
  contracts.describeCreatePermission,
  contracts.describeCreatePermission.line
);
export const describeCreateRemoteWorkLive = implementDescription(
  contracts.describeCreateRemoteWork,
  contracts.describeCreateRemoteWork.line
);
export const describeCreateTimesheetLive = implementDescription(
  contracts.describeCreateTimesheet,
  contracts.describeCreateTimesheet.line
);
export const describeDecideRequestLive = implementDescription(
  contracts.describeDecideRequest,
  contracts.describeDecideRequest.line
);
export const describeDecideTimesheetLive = implementDescription(
  contracts.describeDecideTimesheet,
  contracts.describeDecideTimesheet.line
);
export const describeDeleteAttendanceLive = implementDescription(
  contracts.describeDeleteAttendance,
  contracts.describeDeleteAttendance.line
);
export const describeDeleteTimesheetLive = implementDescription(
  contracts.describeDeleteTimesheet,
  contracts.describeDeleteTimesheet.line
);
export const describeDeleteTimeLogsLive = implementDescription(
  contracts.describeDeleteTimeLogs,
  contracts.describeDeleteTimeLogs.line
);
export const describeEndBreakLive = implementDescription(
  contracts.describeEndBreak,
  contracts.describeEndBreak.line
);
export const describeRegularizeLive = implementDescription(
  contracts.describeRegularize,
  contracts.describeRegularize.line
);
export const describeStartBreakLive = implementDescription(
  contracts.describeStartBreak,
  contracts.describeStartBreak.line
);
export const describeUpdateAttendanceLive = implementDescription(
  contracts.describeUpdateAttendance,
  contracts.describeUpdateAttendance.line
);
export const describeUpdateForLive = implementDescription(
  contracts.describeUpdateFor,
  contracts.describeUpdateFor.line
);
export const describeWithdrawTimesheetLive = implementDescription(
  contracts.describeWithdrawTimesheet,
  contracts.describeWithdrawTimesheet.line
);
