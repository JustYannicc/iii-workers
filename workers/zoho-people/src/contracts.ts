// What the worker offers: every function's id, typed input and output, and typed failures.
// Callers import them from zoho-people/contracts. Every function takes `account`, the name of a
// connected Zoho account; without it the default account is used.
export {
  AttendanceDay,
  Entry,
  Punch,
  ReportDay,
  getAttendance,
  listAttendance,
  listEntries,
} from "./contracts/attendance.ts";
export {
  Balance,
  Employee,
  Holiday,
  Leave,
  LeaveDay,
  LeaveType,
  getEmployee,
  leaveBalance,
  listHolidays,
  listLeave,
} from "./contracts/leave.ts";
export {
  BrowserUnavailable,
  Page,
  WebFailure,
  WebSignInRequired,
  readPage,
} from "./contracts/pages.ts";
export {
  Job,
  Project,
  TimeLog,
  Timesheet,
  createTimeLog,
  listClients,
  listJobs,
  listProjects,
  listTimeLogs,
  listTimesheets,
  updateTimeLog,
} from "./contracts/time.ts";
export {
  RunningTimer,
  getTimer,
  pauseTimer,
  resumeTimer,
  startTimer,
} from "./contracts/timers.ts";
export {
  CompOff,
  Grant,
  OnDuty,
  Permission,
  RemoteWork,
  listCompOff,
  listGrants,
  listOnDuty,
  listOnDutyTypes,
  listPermissionTypes,
  listPermissions,
  listRemoteWork,
} from "./contracts/requests.ts";
export {
  deleteAttendance,
  describeDeleteAttendance,
  addAttendance,
  checkIn,
  checkOut,
  regularize,
  updateAttendance,
  describeAddAttendance,
  describeCheckIn,
  describeCheckOut,
  describeRegularize,
  describeUpdateAttendance,
} from "./contracts/attendance-changes.ts";
export {
  cancelLeave,
  createLeave,
  describeCancelLeave,
  describeCreateLeave,
} from "./contracts/leave-changes.ts";
export {
  cancelCompOff,
  cancelGrant,
  cancelOnDuty,
  cancelPermission,
  cancelRemoteWork,
  createCompOff,
  createGrant,
  createOnDuty,
  createPermission,
  createRemoteWork,
  describeCancelCompOff,
  describeCancelGrant,
  describeCancelOnDuty,
  describeCancelPermission,
  describeCancelRemoteWork,
  describeCreateCompOff,
  describeCreateGrant,
  describeCreateOnDuty,
  describeCreatePermission,
  describeCreateRemoteWork,
} from "./contracts/request-changes.ts";
export {
  NeedsAnotherRoute,
  cancelLeaveDays,
  changeSetting,
  decideRequest,
  endBreak,
  startBreak,
  withdrawTimesheet,
  describeCancelLeaveDays,
  describeChangeSetting,
  describeDecideRequest,
  describeEndBreak,
  describeStartBreak,
  describeWithdrawTimesheet,
} from "./contracts/routes.ts";
export {
  createTimeLogFor,
  createTimesheet,
  decideTimesheet,
  deleteTimeLogs,
  deleteTimesheet,
  updateTimeLogFor,
  describeCreateFor,
  describeCreateTimesheet,
  describeDecideTimesheet,
  describeDeleteTimeLogs,
  describeDeleteTimesheet,
  describeUpdateFor,
} from "./contracts/timesheets.ts";
export { MaybeDone } from "web-sessions/contracts";
export { AlreadySubmitted } from "./contracts/submitted.ts";
export { NotWhatWasApproved } from "./contracts/asking.ts";
export { NeedsPersonApproval } from "person-approval/contract";
export {
  Failure,
  NotTheirTime,
  ServiceRefused,
  UnexpectedAnswer,
} from "./shapes.ts";
