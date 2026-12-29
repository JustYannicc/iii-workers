// What the worker offers: ids, typed input and output, typed failures. A worker that calls home
// imports this file (`import { listStates } from "smart-home/contracts"`); a backend imports
// `smart-home/provider` to sit behind it.
export {
  activateScene,
  askAction,
  callAction,
  callSensitive,
  describeSensitive,
  enableAutomation,
  listAutomations,
  listScenes,
  runAutomation,
} from "./contracts/act.ts";
export {
  Appliance,
  appliances,
  clean,
  commandVacuum,
  listVacuums,
  Vacuum,
} from "./contracts/devices.ts";
export {
  BackendFailed,
  Failure,
  NotAllowed,
  NotFound,
  NotPossible,
  Refused,
  Sensitive,
  Unavailable,
} from "./contracts/errors.ts";
export { onChange } from "./contracts/events.ts";
export { NeedsPersonApproval, QuoteRefused } from "person-approval/contract";
export {
  confirmPlayed,
  describeEditAutomation,
  describeInstallAddon,
  describeManageUsers,
  describePairDevice,
  describeRestoreBackup,
  describeStartAppliance,
  editAutomation,
  editDashboard,
  installAddon,
  manageUsers,
  pairDevice,
  restoreBackup,
  startAppliance,
  streamCamera,
} from "./contracts/routes.ts";
export {
  browse,
  control,
  play,
  playFromStorage,
  Player,
  players,
  PLAYS_FROM_OWN_STORAGE,
  search,
} from "./contracts/media.ts";
export {
  CONTRACT,
  providerContracts,
  reportChanges,
} from "./contracts/provider.ts";
export {
  ActionInfo,
  getDevice,
  getState,
  history,
  image,
  imageLink,
  listActions,
  listAreas,
  listBackends,
  listDevices,
  listStates,
  Problem,
} from "./contracts/read.ts";
export {
  ActionField,
  ActionId,
  Area,
  Attributes,
  BackendId,
  Change,
  Device,
  Floor,
  Found,
  HistoryPoint,
  HomeId,
  Kind,
  optional,
  State,
  Target,
} from "./contracts/shapes.ts";
