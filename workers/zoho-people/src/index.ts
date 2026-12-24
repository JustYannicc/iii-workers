// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";

import manifest from "../package.json" with { type: "json" };
import {
  addAttendanceLive,
  checkInLive,
  checkOutLive,
  deleteAttendanceLive,
  regularizeLive,
  updateAttendanceLive,
} from "./attendance-changes.ts";
import {
  getAttendanceLive,
  listAttendanceLive,
  listEntriesLive,
} from "./attendance.ts";
import * as describing from "./describing.ts";
import { cancelLeaveLive, createLeaveLive } from "./leave-changes.ts";
import {
  getEmployeeLive,
  leaveBalanceLive,
  listHolidaysLive,
  listLeaveLive,
} from "./leave.ts";
import { WEB_SCOPE, readPageLive, signInLive } from "./pages.ts";
import {
  cancelCompOffLive,
  cancelGrantLive,
  cancelOnDutyLive,
  cancelPermissionLive,
  cancelRemoteWorkLive,
  createCompOffLive,
  createGrantLive,
  createOnDutyLive,
  createPermissionLive,
  createRemoteWorkLive,
} from "./request-changes.ts";
import {
  listCompOffLive,
  listGrantsLive,
  listOnDutyLive,
  listOnDutyTypesLive,
  listPermissionTypesLive,
  listPermissionsLive,
  listRemoteWorkLive,
} from "./requests.ts";
import {
  cancelLeaveDaysLive,
  changeSettingLive,
  decideRequestLive,
  endBreakLive,
  startBreakLive,
  withdrawTimesheetLive,
} from "./routes.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import {
  createTimeLogLive,
  listClientsLive,
  listJobsLive,
  listProjectsLive,
  listTimeLogsLive,
  listTimesheetsLive,
  updateTimeLogLive,
} from "./time.ts";
import {
  getTimerLive,
  pauseTimerLive,
  resumeTimerLive,
  startTimerLive,
} from "./timers.ts";
import {
  createTimeLogForLive,
  createTimesheetLive,
  decideTimesheetLive,
  deleteTimeLogsLive,
  deleteTimesheetLive,
  updateTimeLogForLive,
} from "./timesheets.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Attendance, time logs, leave and holidays in Zoho People as functions, for any Zoho account connected through the connect worker.",
  name: manifest.name,
  version: manifest.version,
});

// Every function the worker offers.
const functions = serve(
  addAttendanceLive,
  checkInLive,
  checkOutLive,
  deleteAttendanceLive,
  regularizeLive,
  updateAttendanceLive,
  getAttendanceLive,
  listAttendanceLive,
  listEntriesLive,
  cancelLeaveLive,
  createLeaveLive,
  getEmployeeLive,
  leaveBalanceLive,
  listHolidaysLive,
  listLeaveLive,
  cancelCompOffLive,
  cancelGrantLive,
  cancelOnDutyLive,
  cancelPermissionLive,
  cancelRemoteWorkLive,
  createCompOffLive,
  createGrantLive,
  createOnDutyLive,
  createPermissionLive,
  createRemoteWorkLive,
  listCompOffLive,
  listGrantsLive,
  listOnDutyLive,
  listOnDutyTypesLive,
  listPermissionTypesLive,
  listPermissionsLive,
  listRemoteWorkLive,
  cancelLeaveDaysLive,
  changeSettingLive,
  decideRequestLive,
  endBreakLive,
  startBreakLive,
  withdrawTimesheetLive,
  createTimeLogLive,
  deleteTimeLogsLive,
  listClientsLive,
  listJobsLive,
  listProjectsLive,
  listTimeLogsLive,
  listTimesheetsLive,
  updateTimeLogLive,
  getTimerLive,
  pauseTimerLive,
  resumeTimerLive,
  startTimerLive,
  createTimeLogForLive,
  createTimesheetLive,
  decideTimesheetLive,
  deleteTimesheetLive,
  updateTimeLogForLive,
  readPageLive,
  signInLive,
  ...Object.values(describing)
);

// The functions on the declared settings, and the description connect needs, registered when the
// worker starts.
runMain(
  Layer.mergeAll(
    functions.pipe(
      Layer.provide(settings.layer),
      Layer.provide(keyValueStore({ scope: WEB_SCOPE }))
    ),
    service.registered
  ).pipe(Layer.provide(worker))
);
