// Every function the worker serves, in one layer the worker and the tests share.
import { Layer } from "effect";
import { serve } from "iii-effect";

import {
  activateSceneLive,
  askActionLive,
  callActionLive,
  callSensitiveLive,
  describeSensitiveLive,
  enableAutomationLive,
  listAutomationsLive,
  listScenesLive,
  runAutomationLive,
} from "./handlers/act.ts";
import {
  appliancesLive,
  cleanLive,
  commandVacuumLive,
  listVacuumsLive,
} from "./handlers/devices.ts";
import { onChangeLive, reportChangesLive } from "./handlers/events.ts";
import {
  browseLive,
  controlLive,
  playersLive,
  playLive,
  searchLive,
} from "./handlers/media.ts";
import { picturesSweep } from "./handlers/pictures-sweep.ts";
import { playFromStorageLive } from "./handlers/play-from-storage.ts";
import {
  getDeviceLive,
  getStateLive,
  historyLive,
  imageLive,
  imageLinkLive,
  listActionsLive,
  listAreasLive,
  listDevicesLive,
  listStatesLive,
  listBackendsLive,
} from "./handlers/read.ts";
import {
  confirmPlayedLive,
  describeEditAutomationLive,
  describeInstallAddonLive,
  describeManageUsersLive,
  describePairDeviceLive,
  describeRestoreBackupLive,
  describeStartApplianceLive,
  editAutomationLive,
  editDashboardLive,
  installAddonLive,
  manageUsersLive,
  pairDeviceLive,
  restoreBackupLive,
  startApplianceLive,
  streamCameraLive,
} from "./handlers/routes.ts";

export const functions = Layer.mergeAll(
  serve(
    listAreasLive,
    listDevicesLive,
    getDeviceLive,
    listStatesLive,
    getStateLive,
    listActionsLive,
    historyLive,
    imageLive,
    imageLinkLive,
    listBackendsLive,
    callActionLive,
    askActionLive,
    callSensitiveLive,
    describeSensitiveLive,
    listScenesLive,
    activateSceneLive,
    listAutomationsLive,
    runAutomationLive,
    enableAutomationLive,
    playersLive,
    playLive,
    playFromStorageLive,
    controlLive,
    searchLive,
    browseLive,
    listVacuumsLive,
    cleanLive,
    commandVacuumLive,
    appliancesLive,
    pairDeviceLive,
    streamCameraLive,
    editAutomationLive,
    confirmPlayedLive,
    startApplianceLive,
    editDashboardLive,
    installAddonLive,
    restoreBackupLive,
    manageUsersLive,
    describeEditAutomationLive,
    describeStartApplianceLive,
    describeRestoreBackupLive,
    describeManageUsersLive,
    describePairDeviceLive,
    describeInstallAddonLive,
    onChangeLive,
    reportChangesLive
  ),
  picturesSweep.layer
);
