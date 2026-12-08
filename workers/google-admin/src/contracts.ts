// What the worker offers, for workers that call it (`google-admin/contracts`): every function's
// contract, with typed input, output and failures, and the shapes they share. Every function takes
// `account`, the name of a connected Google account that administers a Workspace; without it the
// default account is used.
export { ServiceRefused, UnexpectedAnswer } from "signalbox-connect/service";

/** What any Google Admin function can fail with. The first two say what a person has to do. */
export { Failure } from "./shared.ts";
export {
  addGroupAlias,
  addUserAlias,
  listGroupAliases,
  listUserAliases,
  removeGroupAlias,
  removeUserAlias,
} from "./aliases.ts";
export {
  Building,
  createBuilding,
  deleteBuilding,
  getBuilding,
  listBuildings,
  updateBuilding,
} from "./buildings.ts";
export {
  CalendarResource,
  createCalendarResource,
  deleteCalendarResource,
  getCalendarResource,
  listCalendarResources,
  updateCalendarResource,
} from "./calendar-resources.ts";
export { getCommand, issueCommand } from "./chromeos-commands.ts";
export {
  changeChromeOsStatus,
  ChromeOsDevice,
  countChromeOs,
  getChromeOs,
  listChromeOs,
  moveChromeOs,
  updateChromeOs,
} from "./chromeos.ts";
export { Customer, getCustomer, updateCustomer } from "./customer.ts";
export {
  createDomain,
  createDomainAlias,
  deleteDomain,
  deleteDomainAlias,
  Domain,
  DomainAlias,
  getDomain,
  getDomainAlias,
  listDomainAliases,
  listDomains,
} from "./domains.ts";
export {
  createFeature,
  deleteFeature,
  Feature,
  getFeature,
  listFeatures,
  renameFeature,
} from "./features.ts";
export {
  createGroup,
  deleteGroup,
  getGroup,
  Group,
  listGroups,
  updateGroup,
} from "./groups.ts";
export {
  addMember,
  getMember,
  hasMember,
  listMembers,
  Member,
  removeMember,
  updateMember,
} from "./members.ts";
export {
  actOnMobile,
  deleteMobile,
  getMobile,
  listMobile,
  MobileDevice,
} from "./mobile.ts";
export {
  createOrgUnit,
  deleteOrgUnit,
  getOrgUnit,
  listOrgUnits,
  OrgUnit,
  updateOrgUnit,
} from "./org-units.ts";
export { deletePhoto, getPhoto, setPhoto } from "./photos.ts";
export {
  createPrintServer,
  createPrintServers,
  deletePrintServer,
  deletePrintServers,
  getPrintServer,
  listPrintServers,
  PrintServer,
  updatePrintServer,
} from "./print-servers.ts";
export { listPrinterModels } from "./printer-models.ts";
export {
  createPrinter,
  createPrinters,
  deletePrinter,
  deletePrinters,
  getPrinter,
  listPrinters,
  Printer,
  updatePrinter,
} from "./printers.ts";
export {
  Activity,
  customerUsage,
  entityUsage,
  listActivities,
  UsageReport,
  userUsage,
} from "./reports.ts";
export {
  createRoleAssignment,
  deleteRoleAssignment,
  getRoleAssignment,
  listRoleAssignments,
  RoleAssignment,
} from "./role-assignments.ts";
export {
  createRole,
  deleteRole,
  getRole,
  listPrivileges,
  listRoles,
  Role,
  updateRole,
} from "./roles.ts";
export {
  createSchema,
  deleteSchema,
  getSchema,
  listSchemas,
  updateSchema,
  UserSchema,
} from "./schemas.ts";
export {
  Asp,
  deleteAsp,
  deleteToken,
  generateVerificationCodes,
  getAsp,
  getToken,
  invalidateVerificationCodes,
  listAsps,
  listTokens,
  listVerificationCodes,
  Token,
  turnOffTwoStep,
} from "./security.ts";
export {
  Application,
  createTransfer,
  DataTransfer,
  getApplication,
  getTransfer,
  listApplications,
  listTransfers,
} from "./transfers.ts";
export {
  createGuest,
  createUser,
  deleteUser,
  getUser,
  listUsers,
  makeAdmin,
  signOut,
  undeleteUser,
  updateUser,
  User,
} from "./users.ts";
export { NotOffered } from "./planned/refusal.ts";
export {
  createSupportCase,
  listLicenses,
  listSubscriptions,
  startDataExport,
  startDataMigration,
  updateGroupSettings,
  updateRecovery,
  verifyDomain,
} from "./planned/account.ts";
export {
  ChromeBrowser,
  EndpointDevice,
  listChromeBrowsers,
  listEndpointDevices,
  updateChromePolicies,
} from "./planned/devices.ts";
export {
  AccessLevel,
  Alert,
  listAccessLevels,
  listAlerts,
  listSamlApps,
  listSettings,
  listSsoProfiles,
  listVaultMatters,
  Matter,
  SamlApp,
  Setting,
  SsoProfile,
  updateAppAccess,
  updateSettings,
} from "./planned/security.ts";
