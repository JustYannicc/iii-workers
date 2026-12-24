// What the worker offers: ids, typed input and output, typed failures, for callers to import as
// `simplelogin/contracts`. Every function takes `account`, the name of a connected SimpleLogin
// account; without it the default account is used.
import { accountRemoved } from "removed-accounts/contract";

export {
  createMailbox,
  deleteMailbox,
  describeCreateMailbox,
  describeDeleteMailbox,
  describeUpdateMailbox,
  domainTrash,
  getAccount,
  getSettings,
  listDomains,
  listMailboxes,
  listNotifications,
  readNotification,
  updateDomain,
  updateMailbox,
  updateSettings,
} from "./contracts/account.ts";
export {
  aliasActivity,
  aliasForSite,
  aliasOptions,
  createContact,
  createCustomAlias,
  createRandomAlias,
  deleteAlias,
  deleteContact,
  describeDeleteAlias,
  describeDeleteContact,
  getAlias,
  listAliases,
  listContacts,
  setAliasEnabled,
  setContactBlocked,
  updateAlias,
} from "./contracts/aliases.ts";
export { NotWhatWasApproved } from "./contracts/deletions.ts";
export {
  NotPossible,
  changePassword,
  createApiKey,
  deleteAccount,
  describeDeleteAccount,
  describeUpgradePlan,
  twoFactor,
  upgradePlan,
  type Impossible,
} from "./contracts/impossible.ts";
export {
  NotOffered,
  createDirectory,
  createDomain,
  importAliases,
  setMailboxPgp,
  type Plan,
} from "./contracts/planned.ts";
export {
  AliasActivity,
  AliasCreated,
  ContactCreated,
  NotificationPosted,
  onAliasActivity,
  onAliasCreated,
  onContactCreated,
  onNotification,
} from "./contracts/events.ts";
export {
  Activity,
  Alias,
  Contact,
  Domain,
  Failure,
  Mailbox,
  Notification,
  Settings,
} from "./shapes.ts";
export { ServiceRefused, UnexpectedAnswer } from "connect/service";

/** Deletes what the worker keeps about removed accounts. */
export const onAccountRemoved = accountRemoved("simplelogin");
