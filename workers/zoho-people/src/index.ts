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
  getAttendanceLive,
  listAttendanceLive,
  listEntriesLive,
  regularizeLive,
  updateAttendanceLive,
} from "./attendance.ts";
import {
  cancelLeaveLive,
  createLeaveLive,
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
  listCompOffLive,
  listGrantsLive,
  listOnDutyLive,
  listOnDutyTypesLive,
  listPermissionTypesLive,
  listPermissionsLive,
  listRemoteWorkLive,
} from "./requests.ts";
import { routesLive } from "./routes.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import {
  createTimeLogForLive,
  createTimeLogLive,
  describeCreateForLive,
  describeUpdateForLive,
  createTimesheetLive,
  deleteTimeLogsLive,
  listClientsLive,
  listJobsLive,
  listProjectsLive,
  listTimeLogsLive,
  listTimesheetsLive,
  updateTimeLogForLive,
  updateTimeLogLive,
} from "./time.ts";
import {
  decideTimesheetLive,
  getTimerLive,
  pauseTimerLive,
  resumeTimerLive,
  startTimerLive,
} from "./timers.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Attendance, time logs, leave and holidays in Zoho People as functions, for any Zoho account connected through the connect worker.",
  name: manifest.name,
  version: manifest.version,
});

// Every function the worker offers.
const functions = serve(
  getAttendanceLive,
  listAttendanceLive,
  listEntriesLive,
  checkInLive,
  checkOutLive,
  addAttendanceLive,
  updateAttendanceLive,
  deleteAttendanceLive,
  regularizeLive,
  listTimeLogsLive,
  createTimeLogForLive,
  describeCreateForLive,
  describeUpdateForLive,
  createTimeLogLive,
  updateTimeLogForLive,
  updateTimeLogLive,
  deleteTimeLogsLive,
  listJobsLive,
  listProjectsLive,
  listClientsLive,
  listTimesheetsLive,
  createTimesheetLive,
  listLeaveLive,
  leaveBalanceLive,
  createLeaveLive,
  cancelLeaveLive,
  listHolidaysLive,
  getEmployeeLive,
  readPageLive,
  signInLive,
  getTimerLive,
  startTimerLive,
  pauseTimerLive,
  resumeTimerLive,
  decideTimesheetLive,
  listRemoteWorkLive,
  createRemoteWorkLive,
  cancelRemoteWorkLive,
  listOnDutyTypesLive,
  listOnDutyLive,
  createOnDutyLive,
  cancelOnDutyLive,
  listPermissionTypesLive,
  listPermissionsLive,
  createPermissionLive,
  cancelPermissionLive,
  listCompOffLive,
  createCompOffLive,
  cancelCompOffLive,
  listGrantsLive,
  createGrantLive,
  cancelGrantLive,
  ...routesLive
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
